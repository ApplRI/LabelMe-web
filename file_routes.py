from fastapi import APIRouter, Depends, HTTPException, UploadFile, File as FastAPIFile
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session
import os
import shutil
import db
import auth

router = APIRouter(prefix="/api/projects", tags=["project-files"])

UPLOAD_DIR = os.path.join(os.path.dirname(__file__), "uploads")
os.makedirs(UPLOAD_DIR, exist_ok=True)

_VIDEO_EXTS = {".mp4", ".avi", ".mov", ".mkv", ".webm", ".m4v"}
_IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".gif", ".tif", ".tiff", ".webp"}
# Yalnız görsel + video uzantılarına izin ver. Bu, .html/.js/.php/.sh gibi
# çalıştırılabilir/aktif içerik yüklenip aynı origin'den servis edilmesini engeller.
_ALLOWED_EXTS = _VIDEO_EXTS | _IMAGE_EXTS


def _file_type(filename: str) -> str:
    ext = os.path.splitext(filename)[1].lower()
    return "video" if ext in _VIDEO_EXTS else "image"


def _safe_filename(name: str) -> str:
    """Yüklenen dosya adını güvenli tek bir bileşene indir: dizin bileşenlerini at
    (basename) ve '.'/'..' gibi yol referanslarını reddet (path-traversal koruması).
    Meşru adlar (ör. 'a..b.png') bozulmadan korunur."""
    base = os.path.basename(name or "").strip()
    if base in ("", ".", ".."):
        return "file"
    return base


def _get_project(project_id: str, user_id: str, session: Session) -> db.Project:
    p = session.query(db.Project).filter_by(id=project_id, user_id=user_id).first()
    if not p:
        raise HTTPException(status_code=404, detail="Project not found")
    return p


@router.post("/{project_id}/files")
def upload_file(
    project_id: str,
    file: UploadFile = FastAPIFile(...),
    current_user: db.User = Depends(auth.get_current_user),
    session: Session = Depends(db.get_db),
):
    _get_project(project_id, current_user.id, session)

    safe_name = _safe_filename(file.filename)
    ext = os.path.splitext(safe_name)[1].lower()
    if ext not in _ALLOWED_EXTS:
        raise HTTPException(
            status_code=400,
            detail=f"İzin verilmeyen dosya türü: '{ext or '(uzantısız)'}'. "
                   f"Yalnız görsel ve video dosyaları yüklenebilir.",
        )
    proj_dir = os.path.join(UPLOAD_DIR, project_id)
    os.makedirs(proj_dir, exist_ok=True)
    dest = os.path.join(proj_dir, safe_name)

    with open(dest, "wb") as f:
        shutil.copyfileobj(file.file, f)

    # Upsert: aynı dosya adı varsa üzerine yaz
    existing = session.query(db.ProjectFile).filter_by(
        project_id=project_id, filename=safe_name
    ).first()
    if existing:
        existing.file_path = dest
        session.commit()
        return {"id": str(existing.id), "filename": existing.filename, "file_type": existing.file_type}

    db_file = db.ProjectFile(
        project_id=project_id,
        filename=safe_name,
        file_path=dest,
        file_type=_file_type(safe_name),
    )
    session.add(db_file)
    session.commit()
    session.refresh(db_file)
    return {"id": str(db_file.id), "filename": db_file.filename, "file_type": db_file.file_type}


@router.get("/{project_id}/files")
def list_files(
    project_id: str,
    current_user: db.User = Depends(auth.get_current_user),
    session: Session = Depends(db.get_db),
):
    _get_project(project_id, current_user.id, session)
    files = session.query(db.ProjectFile).filter_by(project_id=project_id).all()
    return [{"id": str(f.id), "filename": f.filename, "file_type": f.file_type} for f in files]


@router.get("/{project_id}/files/{file_id}/data")
def download_file(
    project_id: str,
    file_id: str,
    current_user: db.User = Depends(auth.get_current_user),
    session: Session = Depends(db.get_db),
):
    _get_project(project_id, current_user.id, session)
    db_file = session.query(db.ProjectFile).filter_by(id=file_id, project_id=project_id).first()
    if not db_file:
        raise HTTPException(status_code=404, detail="File not found")
    if not os.path.exists(db_file.file_path):
        raise HTTPException(status_code=404, detail="File data missing on server")
    return FileResponse(db_file.file_path, filename=db_file.filename)


@router.delete("/{project_id}/files/{file_id}", status_code=204)
def delete_file(
    project_id: str,
    file_id: str,
    current_user: db.User = Depends(auth.get_current_user),
    session: Session = Depends(db.get_db),
):
    _get_project(project_id, current_user.id, session)
    db_file = session.query(db.ProjectFile).filter_by(id=file_id, project_id=project_id).first()
    if not db_file:
        raise HTTPException(status_code=404, detail="File not found")
    if os.path.exists(db_file.file_path):
        os.remove(db_file.file_path)
    session.delete(db_file)
    session.commit()
    return None   # 204 No Content (REST konvansiyonu)
