/* ==========================================================================
   MedAssist AI — Authentication Client Logic (Login & Signup)
   ========================================================================== */

(() => {
    "use strict";

    const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

    function getCsrfToken() {
        const meta = document.querySelector('meta[name="csrf-token"]');
        return meta ? meta.getAttribute("content") : "";
    }

    function applyTheme(theme) {
        const resolved = theme === "dark" ? "dark" : "light";
        document.documentElement.setAttribute("data-theme", resolved);
        const icon = document.getElementById("auth-theme-icon");
        if (icon) {
            icon.className = resolved === "dark" ? "fa-solid fa-sun" : "fa-solid fa-moon";
        }
        try {
            localStorage.setItem("medassist_theme_v1", resolved);
        } catch {
            // Ignore
        }
    }

    function initThemeToggle() {
        try {
            const saved = localStorage.getItem("medassist_theme_v1");
            if (saved === "dark" || saved === "light") {
                applyTheme(saved);
            }
        } catch {
            // Ignore
        }

        const btn = document.getElementById("auth-theme-btn");
        if (btn) {
            btn.addEventListener("click", () => {
                const curr = document.documentElement.getAttribute("data-theme");
                applyTheme(curr === "dark" ? "light" : "dark");
            });
        }
    }

    function initPasswordToggles() {
        document.querySelectorAll(".toggle-pw-btn").forEach((btn) => {
            btn.addEventListener("click", () => {
                const targetId = btn.getAttribute("data-target");
                const input = document.getElementById(targetId);
                if (!input) return;
                const show = input.type === "password";
                input.type = show ? "text" : "password";
                btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
                const icon = btn.querySelector("i");
                if (icon) {
                    icon.className = show ? "fa-regular fa-eye-slash" : "fa-regular fa-eye";
                }
            });
        });
    }

    function showAlert(type, message) {
        const banner = document.getElementById("auth-alert");
        const textEl = document.getElementById("auth-alert-text");
        const iconEl = document.getElementById("auth-alert-icon");
        if (!banner || !textEl) return;

        banner.classList.remove("is-hidden", "is-error", "is-success");
        banner.classList.add(type === "success" ? "is-success" : "is-error");
        if (iconEl) {
            iconEl.className =
                type === "success"
                    ? "fa-solid fa-circle-check"
                    : "fa-solid fa-circle-exclamation";
        }
        textEl.textContent = message;
    }

    function hideAlert() {
        const banner = document.getElementById("auth-alert");
        if (banner) banner.classList.add("is-hidden");
    }

    function setFieldError(inputId, errorId, message) {
        const input = document.getElementById(inputId);
        const err = document.getElementById(errorId);
        if (input) input.classList.toggle("has-error", Boolean(message));
        if (err) err.textContent = message || "";
    }

    function setLoading(btn, isLoading, defaultLabel, loadingLabel) {
        if (!btn) return;
        btn.disabled = isLoading;
        btn.classList.toggle("is-loading", isLoading);
        const labelEl = btn.querySelector(".btn-text");
        if (labelEl) {
            labelEl.textContent = isLoading ? loadingLabel : defaultLabel;
        }
    }

    /* ----------------------------------------------------------------------
       Login Form
       ---------------------------------------------------------------------- */

    function initLoginForm() {
        const form = document.getElementById("login-form");
        if (!form) return;

        const submitBtn = document.getElementById("login-submit-btn");

        form.addEventListener("submit", async (e) => {
            e.preventDefault();
            hideAlert();

            const email = (document.getElementById("login-email").value || "").trim();
            const password = document.getElementById("login-password").value || "";
            const remember = Boolean(document.getElementById("login-remember")?.checked);

            let valid = true;
            if (!email || !EMAIL_RE.test(email)) {
                setFieldError("login-email", "login-email-error", "Please enter a valid email address.");
                valid = false;
            } else {
                setFieldError("login-email", "login-email-error", "");
            }

            if (!password) {
                setFieldError("login-password", "login-password-error", "Password is required.");
                valid = false;
            } else {
                setFieldError("login-password", "login-password-error", "");
            }

            if (!valid) return;

            setLoading(submitBtn, true, "Sign In", "Signing in...");

            try {
                const res = await fetch("/login", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "X-CSRF-Token": getCsrfToken()
                    },
                    body: JSON.stringify({ email, password, remember })
                });

                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                    showAlert("error", data.error || "Invalid email or password.");
                    setLoading(submitBtn, false, "Sign In", "Signing in...");
                    return;
                }

                showAlert("success", data.message || "Signed in! Redirecting to dashboard...");
                window.location.href = data.redirect || "/dashboard";
            } catch {
                showAlert("error", "Network error while signing in. Please try again.");
                setLoading(submitBtn, false, "Sign In", "Signing in...");
            }
        });
    }

    /* ----------------------------------------------------------------------
       Signup Form & Live Password Strength
       ---------------------------------------------------------------------- */

    function evaluatePassword(pw) {
        const rules = {
            length: pw.length >= 8,
            upper: /[A-Z]/.test(pw),
            lower: /[a-z]/.test(pw),
            number: /\d/.test(pw)
        };
        const score = Object.values(rules).filter(Boolean).length;
        const labels = ["", "Weak", "Fair", "Good", "Strong"];
        return { rules, score, label: labels[score] || "Enter password" };
    }

    function initSignupForm() {
        const form = document.getElementById("signup-form");
        if (!form) return;

        const pwInput = document.getElementById("signup-password");
        const strengthWrap = document.getElementById("strength-wrap");
        const strengthLabel = document.getElementById("strength-label");
        const submitBtn = document.getElementById("signup-submit-btn");

        function updateStrengthUI() {
            const val = pwInput.value || "";
            const { rules, score, label } = evaluatePassword(val);
            strengthWrap.setAttribute("data-level", val ? String(score) : "0");
            strengthLabel.textContent = val ? label : "Not entered";

            Object.entries(rules).forEach(([key, met]) => {
                const ruleEl = document.getElementById(`rule-${key}`);
                if (ruleEl) {
                    ruleEl.classList.toggle("is-met", met);
                    const icon = ruleEl.querySelector("i");
                    if (icon) {
                        icon.className = met ? "fa-solid fa-check" : "fa-regular fa-circle";
                    }
                }
            });
        }

        pwInput.addEventListener("input", updateStrengthUI);

        form.addEventListener("submit", async (e) => {
            e.preventDefault();
            hideAlert();

            const name = (document.getElementById("signup-name").value || "").trim();
            const email = (document.getElementById("signup-email").value || "").trim();
            const password = pwInput.value || "";
            const confirmPassword = document.getElementById("signup-confirm").value || "";

            let valid = true;

            if (name.length < 2) {
                setFieldError("signup-name", "signup-name-error", "Please enter your full name (at least 2 characters).");
                valid = false;
            } else {
                setFieldError("signup-name", "signup-name-error", "");
            }

            if (!email || !EMAIL_RE.test(email)) {
                setFieldError("signup-email", "signup-email-error", "Please enter a valid email address.");
                valid = false;
            } else {
                setFieldError("signup-email", "signup-email-error", "");
            }

            const { rules } = evaluatePassword(password);
            if (!rules.length || !rules.upper || !rules.lower || !rules.number) {
                setFieldError(
                    "signup-password",
                    "signup-password-error",
                    "Use 8+ characters with uppercase, lowercase, and a number."
                );
                valid = false;
            } else {
                setFieldError("signup-password", "signup-password-error", "");
            }

            if (confirmPassword !== password || !confirmPassword) {
                setFieldError("signup-confirm", "signup-confirm-error", "Passwords do not match.");
                valid = false;
            } else {
                setFieldError("signup-confirm", "signup-confirm-error", "");
            }

            if (!valid) return;

            setLoading(submitBtn, true, "Create Account", "Creating account...");

            try {
                const res = await fetch("/register", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "X-CSRF-Token": getCsrfToken()
                    },
                    body: JSON.stringify({
                        name,
                        email,
                        password,
                        confirm_password: confirmPassword
                    })
                });

                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                    showAlert("error", data.error || "Unable to create account.");
                    setLoading(submitBtn, false, "Create Account", "Creating account...");
                    return;
                }

                showAlert("success", data.message || "Account created! Redirecting to login...");
                setTimeout(() => {
                    window.location.href = data.redirect || "/login";
                }, 800);
            } catch {
                showAlert("error", "Network error while creating account. Please try again.");
                setLoading(submitBtn, false, "Create Account", "Creating account...");
            }
        });
    }

    document.addEventListener("DOMContentLoaded", () => {
        initThemeToggle();
        initPasswordToggles();
        initLoginForm();
        initSignupForm();
    });
})();
