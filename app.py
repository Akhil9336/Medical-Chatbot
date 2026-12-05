from datetime import timedelta
from functools import wraps
import hmac
import os
import re
import secrets
import sqlite3
from urllib.parse import quote

from dotenv import load_dotenv
from flask import (
    Flask,
    g,
    jsonify,
    redirect,
    render_template,
    request,
    session,
    url_for,
)
from langchain_classic.chains import create_retrieval_chain
from langchain_classic.chains.combine_documents import create_stuff_documents_chain
from langchain_core.prompts import ChatPromptTemplate
from langchain_ollama import ChatOllama
from langchain_pinecone import PineconeVectorStore
from werkzeug.security import check_password_hash, generate_password_hash

from database.db import (
    DatabaseError,
    INSTANCE_DIR,
    add_message,
    create_conversation,
    create_user,
    delete_conversation_for_user,
    get_conversation_for_user,
    get_conversation_messages,
    get_user_by_email,
    get_user_by_id,
    get_user_conversations,
    init_db,
    update_conversation_title,
)
from src.helper import download_hugging_face_embeddings
from src.prompt import *

load_dotenv()

app = Flask(__name__)


def _load_or_create_secret_key() -> str:
    """Load secret key from environment or persist a generated local key in instance/."""
    env_key = os.getenv("FLASK_SECRET_KEY") or os.getenv("SECRET_KEY")
    if env_key:
        return env_key

    os.makedirs(INSTANCE_DIR, exist_ok=True)
    secret_file = os.path.join(INSTANCE_DIR, ".flask_secret")
    if os.path.exists(secret_file):
        with open(secret_file, "r", encoding="utf-8") as f:
            existing = f.read().strip()
            if existing:
                return existing

    generated = secrets.token_hex(32)
    with open(secret_file, "w", encoding="utf-8") as f:
        f.write(generated)
    try:
        os.chmod(secret_file, 0o600)
    except OSError:
        pass
    return generated


app.config["SECRET_KEY"] = _load_or_create_secret_key()
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
app.config["SESSION_COOKIE_SECURE"] = (
    os.getenv("SESSION_COOKIE_SECURE", "false").lower() == "true"
)
app.config["PERMANENT_SESSION_LIFETIME"] = timedelta(days=7)

# Initialize SQLite database schema on startup
init_db()

# ---------------------------------------------------------------------------
# Existing RAG Pipeline Configuration (Preserved Intact)
# ---------------------------------------------------------------------------

PINECONE_API_KEY = os.getenv("PINECONE_API_KEY")

if not PINECONE_API_KEY:
    raise ValueError("PINECONE_API_KEY is missing in .env file")

os.environ["PINECONE_API_KEY"] = PINECONE_API_KEY

# Load Hugging Face embeddings
embeddings = download_hugging_face_embeddings()

# Connect to Pinecone index
index_name = "medical-chatbot"

docsearch = PineconeVectorStore.from_existing_index(
    index_name=index_name,
    embedding=embeddings,
)

# Create retriever
retriever = docsearch.as_retriever(
    search_type="similarity",
    search_kwargs={"k": 3},
)

# Initialize local Ollama LLM
chatModel = ChatOllama(
    model="llama3.2",
    temperature=0.3,
)

# Create prompt
prompt = ChatPromptTemplate.from_messages(
    [
        ("system", system_prompt),
        ("human", "{input}"),
    ]
)

# Create RAG chain
question_answer_chain = create_stuff_documents_chain(
    chatModel,
    prompt,
)

rag_chain = create_retrieval_chain(
    retriever,
    question_answer_chain,
)


# ---------------------------------------------------------------------------
# Security Helpers: CSRF, Validation & Auth Decorators
# ---------------------------------------------------------------------------

EMAIL_REGEX = re.compile(r"^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$")


def get_csrf_token() -> str:
    token = session.get("csrf_token")
    if not token:
        token = secrets.token_urlsafe(32)
        session["csrf_token"] = token
    return token


@app.context_processor
def inject_template_globals():
    return {
        "csrf_token": get_csrf_token(),
        "current_user": getattr(g, "current_user", None),
    }


@app.before_request
def load_authenticated_user_and_verify_csrf():
    g.current_user = None
    user_id = session.get("user_id")
    if user_id is not None:
        user = get_user_by_id(user_id)
        if user is not None:
            g.current_user = user
        else:
            session.pop("user_id", None)

    if request.method in ("POST", "PUT", "PATCH", "DELETE"):
        expected = session.get("csrf_token")
        provided = request.headers.get("X-CSRF-Token")
        if not provided and request.form:
            provided = request.form.get("csrf_token")
        if not provided and request.is_json:
            payload = request.get_json(silent=True) or {}
            provided = payload.get("csrf_token")

        if not expected or not provided or not hmac.compare_digest(expected, str(provided)):
            return jsonify({"error": "Invalid or missing CSRF token."}), 403


def _wants_json_response() -> bool:
    if request.path.startswith("/api/") or request.path in ("/get", "/logout"):
        return True
    if request.is_json:
        return True
    best = request.accept_mimetypes.best_match(["application/json", "text/html"])
    return best == "application/json" and (
        request.accept_mimetypes[best] > request.accept_mimetypes["text/html"]
    )


def login_required(view_func):
    @wraps(view_func)
    def wrapped(*args, **kwargs):
        if getattr(g, "current_user", None) is None:
            if _wants_json_response():
                return jsonify({"error": "Authentication required."}), 401
            return redirect(url_for("login_page"))
        return view_func(*args, **kwargs)

    return wrapped


def _get_payload() -> dict:
    if request.is_json:
        return request.get_json(silent=True) or {}
    return request.form.to_dict()


def _validate_password_strength(password: str) -> str | None:
    if len(password) < 8:
        return "Password must be at least 8 characters long."
    if not re.search(r"[A-Z]", password):
        return "Password must include at least one uppercase letter."
    if not re.search(r"[a-z]", password):
        return "Password must include at least one lowercase letter."
    if not re.search(r"\d", password):
        return "Password must include at least one number."
    return None


def _summarize_title(text: str) -> str:
    cleaned = " ".join(text.strip().split())
    if len(cleaned) <= 50:
        return cleaned or "New Conversation"
    return cleaned[:47].rstrip() + "..."


# ---------------------------------------------------------------------------
# Page Routes
# ---------------------------------------------------------------------------

@app.route("/")
def index():
    if getattr(g, "current_user", None) is not None:
        return redirect(url_for("dashboard"))
    return redirect(url_for("login_page"))


@app.route("/login", methods=["GET"])
def login_page():
    if getattr(g, "current_user", None) is not None:
        return redirect(url_for("dashboard"))
    return render_template("login.html")


@app.route("/signup", methods=["GET"])
def signup_page():
    if getattr(g, "current_user", None) is not None:
        return redirect(url_for("dashboard"))
    return render_template("signup.html")


@app.route("/dashboard", methods=["GET"])
@login_required
def dashboard():
    return render_template("chat.html")


# ---------------------------------------------------------------------------
# Authentication API Routes
# ---------------------------------------------------------------------------

@app.route("/api/csrf-token", methods=["GET"])
def csrf_token_endpoint():
    return jsonify({"csrf_token": get_csrf_token()}), 200


@app.route("/register", methods=["POST"])
def register():
    data = _get_payload()
    name = (data.get("name") or "").strip()
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""
    confirm_password = data.get("confirm_password") or ""

    if not name or not email or not password or not confirm_password:
        return jsonify({"error": "All fields are required."}), 400

    if len(name) < 2 or len(name) > 80:
        return jsonify({"error": "Full name must be between 2 and 80 characters."}), 400

    if not EMAIL_REGEX.match(email):
        return jsonify({"error": "Please enter a valid email address."}), 400

    pw_error = _validate_password_strength(password)
    if pw_error:
        return jsonify({"error": pw_error}), 400

    if password != confirm_password:
        return jsonify({"error": "Passwords do not match."}), 400

    password_hash = generate_password_hash(password)

    try:
        user = create_user(name=name, email=email, password_hash=password_hash)
    except sqlite3.IntegrityError:
        return jsonify({"error": "An account with this email already exists."}), 409
    except DatabaseError:
        return jsonify({"error": "Unable to create account right now."}), 500

    return jsonify(
        {
            "message": "Account created successfully. Please sign in.",
            "user": {
                "id": user["id"],
                "name": user["name"],
                "email": user["email"],
            },
            "redirect": url_for("login_page"),
        }
    ), 201


@app.route("/login", methods=["POST"])
def login():
    data = _get_payload()
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""
    remember_raw = data.get("remember", False)
    remember = (
        remember_raw is True
        or str(remember_raw).lower() in ("true", "1", "on", "yes")
    )

    if not email or not password:
        return jsonify({"error": "Email and password are required."}), 400

    try:
        user = get_user_by_email(email)
    except DatabaseError:
        return jsonify({"error": "Unable to sign in right now."}), 500

    # Never disclose whether the email exists
    if user is None or not check_password_hash(user["password_hash"], password):
        return jsonify({"error": "Invalid email or password."}), 401

    # Rotate / establish clean authenticated session
    session.clear()
    session["user_id"] = user["id"]
    session.permanent = remember
    new_csrf = secrets.token_urlsafe(32)
    session["csrf_token"] = new_csrf

    return jsonify(
        {
            "message": "Login successful.",
            "user": {
                "id": user["id"],
                "name": user["name"],
                "email": user["email"],
            },
            "csrf_token": new_csrf,
            "redirect": url_for("dashboard"),
        }
    ), 200


@app.route("/logout", methods=["POST"])
def logout():
    session.clear()
    new_csrf = secrets.token_urlsafe(32)
    session["csrf_token"] = new_csrf
    return jsonify(
        {
            "message": "Logged out successfully.",
            "csrf_token": new_csrf,
            "redirect": url_for("login_page"),
        }
    ), 200


@app.route("/api/me", methods=["GET"])
@login_required
def api_me():
    user = g.current_user
    return jsonify(
        {
            "id": user["id"],
            "name": user["name"],
            "email": user["email"],
            "created_at": user["created_at"],
        }
    ), 200


# ---------------------------------------------------------------------------
# Conversation & Message Persistence APIs
# ---------------------------------------------------------------------------

@app.route("/api/conversations", methods=["GET"])
@login_required
def api_list_conversations():
    conversations = get_user_conversations(g.current_user["id"])
    return jsonify({"conversations": conversations}), 200


@app.route("/api/conversations", methods=["POST"])
@login_required
def api_create_conversation():
    data = _get_payload()
    title = (data.get("title") or "New Conversation").strip() or "New Conversation"
    conversation = create_conversation(g.current_user["id"], title=title)
    return jsonify({"conversation": conversation}), 201


@app.route("/api/conversations/<int:conversation_id>/messages", methods=["GET"])
@login_required
def api_get_messages(conversation_id: int):
    conversation = get_conversation_for_user(conversation_id, g.current_user["id"])
    if conversation is None:
        return jsonify({"error": "Conversation not found."}), 404

    messages = get_conversation_messages(conversation_id, g.current_user["id"])
    return jsonify(
        {
            "conversation": conversation,
            "messages": messages or [],
        }
    ), 200


@app.route("/api/conversations/<int:conversation_id>", methods=["DELETE"])
@login_required
def api_delete_conversation(conversation_id: int):
    deleted = delete_conversation_for_user(conversation_id, g.current_user["id"])
    if not deleted:
        return jsonify({"error": "Conversation not found."}), 404
    return jsonify({"message": "Conversation deleted."}), 200


# ---------------------------------------------------------------------------
# Existing Medical Chatbot RAG Endpoint (/get) with SQLite Persistence
# ---------------------------------------------------------------------------

@app.route("/get", methods=["POST"])
@login_required
def chat():
    user_id = g.current_user["id"]
    msg = (request.form.get("msg") or "").strip()
    if not msg:
        return jsonify({"error": "Message cannot be empty."}), 400

    conv_id_raw = request.form.get("conversation_id")
    conversation = None

    if conv_id_raw is not None and str(conv_id_raw).strip() != "":
        try:
            conv_id = int(conv_id_raw)
        except ValueError:
            return jsonify({"error": "Invalid conversation ID."}), 400

        conversation = get_conversation_for_user(conv_id, user_id)
        if conversation is None:
            return jsonify({"error": "Conversation not found."}), 404
    else:
        conversation = create_conversation(user_id, title=_summarize_title(msg))
        conv_id = conversation["id"]

    # Persist user message before calling RAG
    add_message(conv_id, "user", msg)

    updated_title = conversation["title"]
    if updated_title == "New Conversation":
        updated_title = _summarize_title(msg)
        update_conversation_title(conv_id, user_id, updated_title)

    print("Question:", msg)

    try:
        response = rag_chain.invoke({"input": msg})
        answer = str(response.get("answer", "")).strip()
        if not answer:
            return jsonify({"error": "Assistant generated an empty response."}), 502
    except Exception as exc:
        print("RAG Error:", exc)
        return jsonify({"error": "Failed to generate a medical response. Please try again."}), 500

    print("Response:", answer)

    # Persist assistant response only after actual RAG output succeeds
    add_message(conv_id, "assistant", answer)

    flask_response = app.make_response(answer)
    flask_response.headers["X-Conversation-Id"] = str(conv_id)
    flask_response.headers["X-Conversation-Title"] = quote(updated_title, safe=" ")
    return flask_response, 200


if __name__ == "__main__":
    app.run(
        host="0.0.0.0",
        port=8080,
        debug=True,
        use_reloader=False,
    )
