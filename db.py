import os
from sqlalchemy import create_engine, Column, String, JSON, DateTime, ForeignKey, text
from sqlalchemy.orm import sessionmaker, declarative_base, relationship
import uuid
from datetime import datetime, timezone


def _utcnow():
    """Zaman-dilimi-bilinçli UTC (datetime.utcnow() Python 3.12+'da deprecated)."""
    return datetime.now(timezone.utc)

# SQLite fallback (PostgreSQL gerekmez). Üretim/docker DATABASE_URL'i set eder.
# Varsayılan dosya adı "labelme.db" — eskiden "labelme_test.db" idi (üretimde
# "test" adlı DB kafa karıştırıcıydı). Geriye dönük uyumluluk: yeni dosya yoksa
# ama eski labelme_test.db varsa, mevcut veriyi kaybetmemek için onu kullan.
_DIR = os.path.dirname(__file__)
_DEFAULT_DB = os.path.join(_DIR, "labelme.db")
_LEGACY_DB = os.path.join(_DIR, "labelme_test.db")
DB_PATH = _DEFAULT_DB
if not os.path.exists(_DEFAULT_DB) and os.path.exists(_LEGACY_DB):
    DB_PATH = _LEGACY_DB
DATABASE_URL = os.environ.get("DATABASE_URL", f"sqlite:///{DB_PATH}")

engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False} if "sqlite" in DATABASE_URL else {})
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

Base = declarative_base()

def _uuid():
    return str(uuid.uuid4())

# Modeller
class User(Base):
    __tablename__ = "users"
    id = Column(String(36), primary_key=True, default=_uuid)
    username = Column(String(255), unique=True, index=True, nullable=False)
    password_hash = Column(String(255), nullable=False)
    role = Column(String(20), default="user", nullable=False)
    created_at = Column(DateTime, default=_utcnow)
    projects = relationship("Project", back_populates="owner", cascade="all, delete-orphan")

class Project(Base):
    __tablename__ = "projects"
    id = Column(String(36), primary_key=True, default=_uuid)
    user_id = Column(String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    name = Column(String(255), nullable=False)
    storage_type = Column(String(50), default="cloud")
    project_data = Column(JSON, default=dict)
    created_at = Column(DateTime, default=_utcnow)
    updated_at = Column(DateTime, default=_utcnow, onupdate=_utcnow)
    owner = relationship("User", back_populates="projects")
    files = relationship("ProjectFile", back_populates="project", cascade="all, delete-orphan")

class ProjectFile(Base):
    __tablename__ = "project_files"
    id = Column(String(36), primary_key=True, default=_uuid)
    project_id = Column(String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False)
    filename = Column(String(255), nullable=False)
    file_path = Column(String(1024), nullable=False)
    file_type = Column(String(50), default="image")
    uploaded_at = Column(DateTime, default=_utcnow)
    project = relationship("Project", back_populates="files")

class AppSetting(Base):
    """Uygulama geneli anahtar-değer ayarları (JSON). Örn. key='analysis' →
    Analiz sekmesinin kullandığı model/parametre varsayılanları (routes_settings.py)."""
    __tablename__ = "app_settings"
    key = Column(String(64), primary_key=True)
    value = Column(JSON, default=dict, nullable=False)
    updated_by = Column(String(255), nullable=True)
    updated_at = Column(DateTime, default=_utcnow, onupdate=_utcnow)

# Tabloları oluştur
Base.metadata.create_all(bind=engine)


def _ensure_user_role_column():
    """
    Eski veritabanlarında users.role kolonu yoksa ekler.
    Bu sayede migration aracı olmadan geriye dönük uyumluluk sağlanır.
    """
    with engine.begin() as conn:
        if "sqlite" in DATABASE_URL:
            result = conn.execute(text("PRAGMA table_info(users)")).fetchall()
            columns = {row[1] for row in result}
            if "role" not in columns:
                conn.execute(text("ALTER TABLE users ADD COLUMN role VARCHAR(20) NOT NULL DEFAULT 'user'"))


_ensure_user_role_column()

# DB Dependency
def get_db():
    db = SessionLocal()
    try:
        yield db
    except Exception:
        # İstek işlenirken hata olursa oturumu açıkça geri al — yarım commit'le
        # kirli bağlantının havuza dönmesini önler (sürücüden bağımsız garanti).
        db.rollback()
        raise
    finally:
        db.close()
