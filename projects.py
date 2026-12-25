from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session
from typing import List, Dict, Any, Optional
import db
import auth

router = APIRouter(prefix="/api/projects", tags=["projects"])

class ProjectCreate(BaseModel):
    name: str
    storage_type: str = "cloud"
    project_data: Dict[str, Any] = {}

class ProjectUpdate(BaseModel):
    name: Optional[str] = None
    project_data: Optional[Dict[str, Any]] = None

class ProjectResponse(BaseModel):
    id: str
    name: str
    storage_type: str
    project_data: Dict[str, Any]

    class Config:
        from_attributes = True


def _serialize(project: db.Project) -> Dict[str, Any]:
    """Project ORM nesnesini API yanıtına çevir (UUID → str)."""
    return {
        "id": str(project.id),
        "name": project.name,
        "storage_type": project.storage_type,
        "project_data": project.project_data,
    }


def _get_owned_project(project_id: str, user_id: str, session: Session) -> db.Project:
    """Kullanıcıya ait projeyi getir; yoksa/başkasınınsa 404 (IDOR koruması)."""
    project = session.query(db.Project).filter(
        db.Project.id == project_id, db.Project.user_id == user_id
    ).first()
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    return project


@router.post("", response_model=ProjectResponse)
def create_project(project: ProjectCreate, current_user: db.User = Depends(auth.get_current_user), session: Session = Depends(db.get_db)):
    db_project = db.Project(
        user_id=current_user.id,
        name=project.name,
        storage_type=project.storage_type,
        project_data=project.project_data
    )
    session.add(db_project)
    session.commit()
    session.refresh(db_project)
    return _serialize(db_project)

@router.get("", response_model=List[ProjectResponse])
def get_projects(current_user: db.User = Depends(auth.get_current_user), session: Session = Depends(db.get_db)):
    projects = session.query(db.Project).filter(db.Project.user_id == current_user.id).all()
    return [_serialize(p) for p in projects]

@router.get("/{project_id}", response_model=ProjectResponse)
def get_project(project_id: str, current_user: db.User = Depends(auth.get_current_user), session: Session = Depends(db.get_db)):
    return _serialize(_get_owned_project(project_id, current_user.id, session))

@router.put("/{project_id}", response_model=ProjectResponse)
def update_project(project_id: str, project_update: ProjectUpdate, current_user: db.User = Depends(auth.get_current_user), session: Session = Depends(db.get_db)):
    project = _get_owned_project(project_id, current_user.id, session)

    if project_update.name is not None:
        project.name = project_update.name
    if project_update.project_data is not None:
        project.project_data = project_update.project_data

    session.commit()
    session.refresh(project)
    return _serialize(project)

@router.delete("/{project_id}", status_code=204)
def delete_project(project_id: str, current_user: db.User = Depends(auth.get_current_user), session: Session = Depends(db.get_db)):
    project = _get_owned_project(project_id, current_user.id, session)
    session.delete(project)
    session.commit()
    return None   # 204 No Content (REST konvansiyonu)
