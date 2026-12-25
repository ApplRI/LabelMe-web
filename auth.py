from fastapi import APIRouter, Depends, HTTPException, Header, Query, Request, status
from fastapi.security import OAuth2PasswordBearer
from pydantic import BaseModel
from sqlalchemy.orm import Session
import bcrypt
import hashlib
import hmac
import logging
import os
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Optional
from jose import JWTError, jwt
import db

log = logging.getLogger("labelme.auth")

router = APIRouter(prefix="/api/auth", tags=["auth"])

# JWT Secret — env değişkeninden oku; üretimde mutlaka güçlü bir değer set edin.
# Örnek: export LABELME_JWT_SECRET=$(python -c "import secrets; print(secrets.token_hex(32))")
_default_secret = "labelme_web_secret_key_super_secret"
SECRET_KEY = os.environ.get("LABELME_JWT_SECRET", _default_secret)

# Üretimde (LABELME_ENV=production) varsayılan secret ile başlatmayı durdur.
_is_production = os.environ.get("LABELME_ENV", "development").lower() == "production"
if SECRET_KEY == _default_secret:
    if _is_production:
        log.critical(
            "LABELME_ENV=production ama LABELME_JWT_SECRET set edilmedi! "
            "Bir secret üretin: python -c \"import secrets; print(secrets.token_hex(32))\" "
            "ve docker-compose.yml veya .env dosyasına ekleyin."
        )
        sys.exit(1)
    else:
        log.warning(
            "LABELME_JWT_SECRET set edilmedi (geliştirme modu). "
            "Üretimde LABELME_ENV=production ve güçlü bir secret kullanın."
        )

ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 60 * 24 * 7 # 1 week

# Şifre hash'leme: bcrypt. Yeni şifreler bcrypt ($2b$...) ile hash'lenir.
# Eski kayıtlardaki düz SHA-256 hash'leri verify_password içinde geriye dönük
# olarak desteklenir (kullanıcı kilitlenmesini önlemek için).


def _bcrypt_password_bytes(password: str) -> bytes:
    return password.encode("utf-8")[:72]

class UserCreate(BaseModel):
    username: str
    password: str

class AdminCreateUser(BaseModel):
    username: str
    password: str
    role: str = "user"

class ChangePassword(BaseModel):
    current_password: str
    new_password: str

class AdminSetPassword(BaseModel):
    username: str
    new_password: str

class UserLogin(BaseModel):
    username: str
    password: str

class Token(BaseModel):
    access_token: str
    token_type: str
    username: str
    user_id: str
    role: str

def verify_password(plain_password, hashed_password):
    if not hashed_password:
        return False
    # bcrypt hash ($2a$ / $2b$ / $2y$) → bcrypt ile doğrula.
    if hashed_password.startswith("$2"):
        try:
            return bcrypt.checkpw(
                _bcrypt_password_bytes(plain_password),
                hashed_password.encode("utf-8"),
            )
        except Exception:
            return False
    # Geriye dönük uyumluluk: eski düz SHA-256 hexdigest (64 karakter).
    # Sabit-zamanlı karşılaştırma (timing attack'a karşı).
    return hmac.compare_digest(
        hashlib.sha256(plain_password.encode()).hexdigest(), hashed_password
    )

def get_password_hash(password):
    return bcrypt.hashpw(_bcrypt_password_bytes(password), bcrypt.gensalt()).decode("utf-8")

def create_access_token(data: dict):
    to_encode = data.copy()
    now = datetime.now(timezone.utc)
    expire = now + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    # iat (issued-at): token'ın ne zaman üretildiğini taşır. Şifre/rol değişimi
    # sonrası "eski token" tespiti gibi ileride iptal stratejileri için gerekli.
    to_encode.update({"exp": expire, "iat": now})
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)

_DEFAULT_ADMIN_PW = "dev-admin-pass"
_DEFAULT_USER_PW = "dev-user-pass"
DEFAULT_ADMIN_USERNAME = os.environ.get("LABELME_ADMIN_USERNAME", "admin")
DEFAULT_ADMIN_PASSWORD = os.environ.get("LABELME_ADMIN_PASSWORD", _DEFAULT_ADMIN_PW)
DEFAULT_USER_USERNAME = os.environ.get("LABELME_USER_USERNAME", "demo")
DEFAULT_USER_PASSWORD = os.environ.get("LABELME_USER_PASSWORD", _DEFAULT_USER_PW)

# Üretimde zayıf/bilinen varsayılan admin şifresiyle başlatmayı durdur — JWT secret
# gate ile aynı mantık. docker-compose varsayılanı dev-admin-pass olarak *set* edebildiği
# için sadece "env tanımlı mı" değil, değerin kendisi karşılaştırılır.
if _is_production:
    if DEFAULT_ADMIN_PASSWORD == _DEFAULT_ADMIN_PW:
        log.critical(
            "LABELME_ENV=production ama admin şifresi varsayılan (%s / dev-admin-pass)! "
            "Herkesçe bilinen bu şifreyle üretime çıkmak güvenlik açığıdır. "
            "LABELME_ADMIN_PASSWORD ile güçlü bir şifre set edip yeniden başlatın.",
            DEFAULT_ADMIN_USERNAME,
        )
        sys.exit(1)
    if DEFAULT_USER_PASSWORD == _DEFAULT_USER_PW:
        log.warning(
            "Üretimde varsayılan kullanıcı şifresi kullanılıyor (%s / dev-user-pass). "
            "LABELME_USER_PASSWORD ile değiştirmeniz önerilir.",
            DEFAULT_USER_USERNAME,
        )


def _ensure_default_users(session: Session):
    admin = session.query(db.User).filter(db.User.username == DEFAULT_ADMIN_USERNAME).first()
    if not admin:
        admin = db.User(
            username=DEFAULT_ADMIN_USERNAME,
            password_hash=get_password_hash(DEFAULT_ADMIN_PASSWORD),
            role="admin",
        )
        session.add(admin)

    user = session.query(db.User).filter(db.User.username == DEFAULT_USER_USERNAME).first()
    if not user:
        user = db.User(
            username=DEFAULT_USER_USERNAME,
            password_hash=get_password_hash(DEFAULT_USER_PASSWORD),
            role="user",
        )
        session.add(user)

    try:
        session.commit()
    except Exception:
        # Eşzamanlı/tekrarlı tohumlama (unique username) ya da DB hatası → temiz dön.
        session.rollback()
        log.warning("Varsayılan kullanıcı tohumlaması atlandı (zaten var olabilir).", exc_info=True)


# ── Login rate-limiting (brute-force koruması) ────────────────
# Basit, bağımlılıksız, bellek-içi kayan pencere: (ip, kullanıcı) başına son
# başarısız denemeler tutulur. Eşik aşılırsa 429. Başarıda anahtar temizlenir.
_LOGIN_MAX_FAILS = int(os.environ.get("LABELME_LOGIN_MAX_FAILS", "10"))
_LOGIN_WINDOW_SEC = int(os.environ.get("LABELME_LOGIN_WINDOW_SEC", "300"))   # 5 dk
_login_fails: dict = {}
_login_lock = threading.Lock()


def _login_key(request: Request, username: str) -> str:
    ip = request.client.host if request and request.client else "?"
    return f"{ip}::{(username or '').lower()}"


@router.post("/register", response_model=Token)
def register(user: UserCreate, session: Session = Depends(db.get_db)):
    raise HTTPException(
        status_code=403,
        detail="Public register kapali. Yeni kullaniciyi sadece admin olusturabilir."
    )

@router.post("/login", response_model=Token)
def login(user: UserLogin, request: Request, session: Session = Depends(db.get_db)):
    # NOT: Varsayılan kullanıcı tohumlaması artık her login'de DEĞİL, başlangıçta
    # (server.py lifespan) tek seferlik yapılır — eşzamanlı login'lerde çift-insert
    # → IntegrityError → 500 yarışı ortadan kalkar.
    key = _login_key(request, user.username)
    now = time.time()
    with _login_lock:
        recent = [t for t in _login_fails.get(key, []) if now - t < _LOGIN_WINDOW_SEC]
        _login_fails[key] = recent
        if len(recent) >= _LOGIN_MAX_FAILS:
            raise HTTPException(
                status_code=429,
                detail="Çok fazla başarısız giriş denemesi. Lütfen birkaç dakika sonra tekrar deneyin.",
            )

    db_user = session.query(db.User).filter(db.User.username == user.username).first()
    if not db_user or not verify_password(user.password, db_user.password_hash):
        with _login_lock:
            _login_fails.setdefault(key, []).append(now)
        raise HTTPException(status_code=401, detail="Incorrect username or password")

    # Başarılı giriş → bu anahtarın başarısız sayacını sıfırla.
    with _login_lock:
        _login_fails.pop(key, None)

    # Eski düz SHA-256 hash'leri başarılı login'de bcrypt'e yükselt (kademeli geçiş).
    if db_user.password_hash and not db_user.password_hash.startswith("$2"):
        try:
            db_user.password_hash = get_password_hash(user.password)
            session.commit()
            log.info("Kullanıcı '%s' şifre hash'i bcrypt'e yükseltildi.", db_user.username)
        except Exception:
            session.rollback()
            log.warning("Şifre hash yükseltmesi başarısız (kullanıcı=%s)", db_user.username, exc_info=True)

    access_token = create_access_token(
        data={"sub": db_user.username, "user_id": str(db_user.id), "role": db_user.role}
    )
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "username": db_user.username,
        "user_id": str(db_user.id),
        "role": db_user.role,
    }

# Bağımlılık (Dependency) olarak kullanılacak
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/login")

_credentials_exception = HTTPException(
    status_code=status.HTTP_401_UNAUTHORIZED,
    detail="Could not validate credentials",
    headers={"WWW-Authenticate": "Bearer"},
)


def _user_from_token(token: str, session: Session) -> db.User:
    """JWT'yi doğrula ve karşılık gelen kullanıcıyı döndür (yoksa 401)."""
    if not token:
        raise _credentials_exception
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        user_id: str = payload.get("user_id")
        if user_id is None:
            raise _credentials_exception
    except JWTError:
        raise _credentials_exception
    user = session.query(db.User).filter(db.User.id == user_id).first()
    if user is None:
        raise _credentials_exception
    return user


def get_current_user(token: str = Depends(oauth2_scheme), session: Session = Depends(db.get_db)):
    """Standart bağımlılık — token'ı `Authorization: Bearer ...` başlığından okur."""
    return _user_from_token(token, session)


def get_current_user_flexible(
    authorization: Optional[str] = Header(None),
    access_token: Optional[str] = Query(None),
    session: Session = Depends(db.get_db),
):
    """Token'ı önce `Authorization` başlığından, yoksa `?access_token=` sorgu
    parametresinden okur. `<img src>` gibi başlık gönderemeyen istekler (örn.
    /projects/image) için gereklidir. NOT: query-param token sunucu loglarına
    düşebilir — yalnız güvenilir LAN/streaming senaryosu için kullanılır."""
    token = None
    if authorization and authorization.lower().startswith("bearer "):
        token = authorization.split(" ", 1)[1].strip()
    elif access_token:
        token = access_token.strip()
    return _user_from_token(token, session)


def get_current_admin(current_user: db.User = Depends(get_current_user)):
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Bu islem yalnizca admin kullaniciya acik.")
    return current_user


@router.post("/admin/create-user")
def admin_create_user(
    payload: AdminCreateUser,
    _admin: db.User = Depends(get_current_admin),
    session: Session = Depends(db.get_db)
):
    role = (payload.role or "user").strip().lower()
    if role not in ("user", "admin"):
        raise HTTPException(status_code=400, detail="role sadece 'user' veya 'admin' olabilir.")

    # Sunucu-tarafı doğrulama (frontend kontrolü bypass edilebilir): kullanıcı adı
    # ve şifre için asgari uzunluk. Aksi halde direct API çağrısıyla 1 karakterlik
    # (pratikte şifresiz) hesap oluşturulabiliyordu.
    username = (payload.username or "").strip()
    if len(username) < 3:
        raise HTTPException(status_code=400, detail="Kullanıcı adı en az 3 karakter olmalı.")
    if len(payload.password or "") < 6:
        raise HTTPException(status_code=400, detail="Şifre en az 6 karakter olmalı.")

    exists = session.query(db.User).filter(db.User.username == username).first()
    if exists:
        raise HTTPException(status_code=400, detail="Username already registered")

    new_user = db.User(
        username=payload.username.strip(),
        password_hash=get_password_hash(payload.password),
        role=role,
    )
    session.add(new_user)
    session.commit()
    session.refresh(new_user)

    return {
        "id": str(new_user.id),
        "username": new_user.username,
        "role": new_user.role,
        "message": "Kullanici olusturuldu.",
    }


# ── Parola yönetimi ───────────────────────────────────────────
def _check_new_password(pw: Optional[str]):
    if len(pw or "") < 6:
        raise HTTPException(status_code=400, detail="Yeni parola en az 6 karakter olmalı.")


@router.post("/change-password")
def change_password(
    payload: ChangePassword,
    current_user: db.User = Depends(get_current_user),
    session: Session = Depends(db.get_db),
):
    """Oturum sahibi kendi parolasını değiştirir (mevcut parola doğrulanır)."""
    if not verify_password(payload.current_password, current_user.password_hash):
        raise HTTPException(status_code=400, detail="Mevcut parola hatalı.")
    _check_new_password(payload.new_password)
    current_user.password_hash = get_password_hash(payload.new_password)
    session.add(current_user)
    session.commit()
    return {"username": current_user.username, "message": "Parola değiştirildi."}


@router.get("/admin/users")
def admin_list_users(
    _admin: db.User = Depends(get_current_admin),
    session: Session = Depends(db.get_db),
):
    """Admin: kullanıcı listesi (id, kullanıcı adı, rol)."""
    users = session.query(db.User).order_by(db.User.username).all()
    return [{"id": str(u.id), "username": u.username, "role": u.role} for u in users]


@router.post("/admin/set-password")
def admin_set_password(
    payload: AdminSetPassword,
    _admin: db.User = Depends(get_current_admin),
    session: Session = Depends(db.get_db),
):
    """Admin: herhangi bir kullanıcının (admin dahil) parolasını mevcut parola
    sorulmadan yeniler."""
    username = (payload.username or "").strip()
    user = session.query(db.User).filter(db.User.username == username).first()
    if user is None:
        raise HTTPException(status_code=404, detail="Kullanıcı bulunamadı.")
    _check_new_password(payload.new_password)
    user.password_hash = get_password_hash(payload.new_password)
    session.add(user)
    session.commit()
    log.info("Admin '%s' kullanıcı '%s' parolasını yeniledi.", _admin.username, user.username)
    return {"username": user.username, "message": "Parola güncellendi."}
