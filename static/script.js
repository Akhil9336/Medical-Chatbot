/* ==========================================================================
   MedAssist AI — Vanilla JavaScript Controller
   SQLite-Backed Conversations, Auth Session, CSRF, & Animated Doctor State
   ========================================================================== */

(() => {
    "use strict";

    const STORAGE_KEYS = {
        THEME: "medassist_theme_v1",
        SIDEBAR_COLLAPSED: "medassist_sidebar_collapsed_v1",
        STREAM_SPEECH: "medassist_stream_speech_v1"
    };

    const STATUS_LABELS = {
        idle: "Ready to help",
        greeting: "Greeting you...",
        listening: "Listening...",
        thinking: "Thinking about your question...",
        speaking: "Speaking...",
        completed: "Response complete"
    };

    const HERO_BADGE_LABELS = {
        idle: "Hello! I'm ready whenever you are.",
        greeting: "Hello! I'm your AI Health Assistant.",
        listening: "Listening closely to your question...",
        thinking: "Thinking about your question...",
        speaking: "Sharing health information with you...",
        completed: "Hope that helps! Ask anything else anytime."
    };

    // DOM Elements
    const dom = {
        appShell: document.getElementById("app-shell"),
        sidebar: document.getElementById("sidebar"),
        sidebarBackdrop: document.getElementById("sidebar-backdrop"),
        sidebarCollapseBtn: document.getElementById("sidebar-collapse-btn"),
        mobileMenuBtn: document.getElementById("mobile-menu-btn"),
        brandLogo: document.getElementById("brand-logo"),
        newChatBtn: document.getElementById("new-chat-btn"),
        headerNewChatBtn: document.getElementById("header-new-chat-btn"),
        searchChatsInput: document.getElementById("search-chats-input"),
        chatHistoryList: document.getElementById("chat-history-list"),
        healthTopicsList: document.getElementById("health-topics-list"),
        themeToggleBtn: document.getElementById("theme-toggle-btn"),
        themeIcon: document.getElementById("theme-icon"),
        headerDoctorSlot: document.getElementById("header-doctor-slot"),
        heroDoctorSlot: document.getElementById("hero-doctor-slot"),
        heroSpeechText: document.getElementById("hero-speech-text"),
        doctorStatusPill: document.getElementById("doctor-status-pill"),
        doctorStatusText: document.getElementById("doctor-status-text"),
        workspaceBody: document.getElementById("workspace-body"),
        welcomeScreen: document.getElementById("welcome-screen"),
        suggestionGrid: document.getElementById("suggestion-grid"),
        chatArea: document.getElementById("chat-area"),
        messagesContainer: document.getElementById("messages-container"),
        scrollBottomBtn: document.getElementById("scroll-bottom-btn"),
        chatForm: document.getElementById("chat-form"),
        messageInput: document.getElementById("message-input"),
        sendBtn: document.getElementById("send-btn"),
        settingsBtn: document.getElementById("settings-btn"),
        settingsModal: document.getElementById("settings-modal"),
        closeSettingsBtn: document.getElementById("close-settings-btn"),
        modalThemeBtn: document.getElementById("modal-theme-btn"),
        settingStreamSpeech: document.getElementById("setting-stream-speech"),
        modalLogoutBtn: document.getElementById("modal-logout-btn"),
        logoutBtn: document.getElementById("logout-btn"),
        userAvatarInitials: document.getElementById("user-avatar-initials"),
        userDisplayName: document.getElementById("user-display-name"),
        userDisplayEmail: document.getElementById("user-display-email"),
        modalAccountEmail: document.getElementById("modal-account-email"),
        doctorTemplate: document.getElementById("doctor-svg-template")
    };

    // Application State
    const state = {
        currentUser: null,
        conversations: [],
        activeChatId: null,
        activeMessages: [],
        searchQuery: "",
        doctorState: "idle",
        isRequestPending: false,
        isSpeaking: false,
        streamSpeech: true,
        activeMessageDoctorEl: null,
        activeAbortController: null,
        timers: {
            greeting: null,
            completed: null,
            listenTransition: null,
            speaking: null
        }
    };

    /* ----------------------------------------------------------------------
       CSRF, API Helpers & Session Utilities
       ---------------------------------------------------------------------- */

    function getCsrfToken() {
        const meta = document.querySelector('meta[name="csrf-token"]');
        return meta ? meta.getAttribute("content") : "";
    }

    function getActiveSessionStorageKey() {
        const uid = state.currentUser ? state.currentUser.id : "anon";
        return `medassist_active_conv_${uid}`;
    }

    function saveActiveConversationPointer(convId) {
        try {
            const key = getActiveSessionStorageKey();
            if (convId !== null && convId !== undefined) {
                sessionStorage.setItem(key, String(convId));
            } else {
                sessionStorage.removeItem(key);
            }
        } catch {
            // Ignore storage restrictions
        }
    }

    function loadActiveConversationPointer() {
        try {
            const val = sessionStorage.getItem(getActiveSessionStorageKey());
            return val ? Number(val) : null;
        } catch {
            return null;
        }
    }

    async function apiRequest(url, options = {}) {
        const headers = new Headers(options.headers || {});
        const method = (options.method || "GET").toUpperCase();
        if (method !== "GET" && method !== "HEAD") {
            headers.set("X-CSRF-Token", getCsrfToken());
        }

        const response = await fetch(url, {
            ...options,
            headers
        });

        if (response.status === 401) {
            window.location.href = "/login";
            throw new Error("Authentication required");
        }

        return response;
    }

    /* ----------------------------------------------------------------------
       Time Parsing, Escaping & Safe Rich Formatting
       ---------------------------------------------------------------------- */

    function parseServerTimestamp(ts) {
        if (!ts) return new Date();
        if (typeof ts === "number") return new Date(ts);
        const normalized = String(ts).includes("T") ? ts : String(ts).replace(" ", "T") + "Z";
        const parsed = new Date(normalized);
        return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
    }

    function formatTime(ts) {
        const d = parseServerTimestamp(ts);
        return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    }

    function formatRelativeDay(ts) {
        const date = parseServerTimestamp(ts);
        const now = new Date();
        if (date.toDateString() === now.toDateString()) {
            return formatTime(ts);
        }
        return date.toLocaleDateString([], { month: "short", day: "numeric" });
    }

    function escapeHtml(str) {
        return String(str)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function applyInlineFormatting(escapedLine) {
        return escapedLine
            .replace(/`([^`]+)`/g, "<code>$1</code>")
            .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
            .replace(/\*([^*]+)\*/g, "<em>$1</em>");
    }

    function formatMedicalResponse(rawText) {
        const safeText = escapeHtml(rawText || "").replace(/\r\n/g, "\n").trim();
        if (!safeText) {
            return "<p>I did not receive a response. Please try asking again.</p>";
        }

        const lines = safeText.split("\n");
        const htmlParts = [];
        let listType = null;
        let paragraphLines = [];

        function flushParagraph() {
            if (paragraphLines.length > 0) {
                const joined = paragraphLines.map(applyInlineFormatting).join("<br>");
                htmlParts.push(`<p>${joined}</p>`);
                paragraphLines = [];
            }
        }

        function closeList() {
            if (listType) {
                htmlParts.push(`</${listType}>`);
                listType = null;
            }
        }

        for (const rawLine of lines) {
            const line = rawLine.trim();

            if (!line) {
                flushParagraph();
                closeList();
                continue;
            }

            const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
            if (headingMatch) {
                flushParagraph();
                closeList();
                const tag = headingMatch[1].length <= 2 ? "h3" : "h4";
                htmlParts.push(`<${tag}>${applyInlineFormatting(headingMatch[2])}</${tag}>`);
                continue;
            }

            const ulMatch = line.match(/^[-*•]\s+(.+)$/);
            if (ulMatch) {
                flushParagraph();
                if (listType !== "ul") {
                    closeList();
                    listType = "ul";
                    htmlParts.push("<ul>");
                }
                htmlParts.push(`<li>${applyInlineFormatting(ulMatch[1])}</li>`);
                continue;
            }

            const olMatch = line.match(/^\d+\.\s+(.+)$/);
            if (olMatch) {
                flushParagraph();
                if (listType !== "ol") {
                    closeList();
                    listType = "ol";
                    htmlParts.push("<ol>");
                }
                htmlParts.push(`<li>${applyInlineFormatting(olMatch[1])}</li>`);
                continue;
            }

            closeList();
            paragraphLines.push(line);
        }

        flushParagraph();
        closeList();

        return htmlParts.join("");
    }

    /* ----------------------------------------------------------------------
       Doctor SVG Hydration & Single-Active State Machine
       ---------------------------------------------------------------------- */

    function createDoctorElement(initialState = "idle") {
        const fragment = dom.doctorTemplate.content.cloneNode(true);
        const doctorEl = fragment.querySelector(".doctor-character");
        doctorEl.setAttribute("data-doctor-state", initialState);
        return doctorEl;
    }

    function clearDoctorTimers() {
        clearTimeout(state.timers.greeting);
        clearTimeout(state.timers.completed);
        clearTimeout(state.timers.listenTransition);
    }

    function setDoctorState(nextState, customStatusText = null) {
        clearDoctorTimers();
        state.doctorState = nextState;

        const headerDoc = dom.headerDoctorSlot.querySelector(".doctor-character");
        const heroDoc = dom.heroDoctorSlot.querySelector(".doctor-character");

        if (headerDoc) headerDoc.setAttribute("data-doctor-state", nextState);
        if (heroDoc) heroDoc.setAttribute("data-doctor-state", nextState);
        if (state.activeMessageDoctorEl) {
            state.activeMessageDoctorEl.setAttribute("data-doctor-state", nextState);
        }

        const pillState = nextState === "completed" || nextState === "greeting" ? "idle" : nextState;
        dom.doctorStatusPill.setAttribute("data-state", pillState);
        dom.doctorStatusText.textContent = customStatusText || STATUS_LABELS[nextState] || STATUS_LABELS.idle;

        if (dom.heroSpeechText) {
            dom.heroSpeechText.textContent =
                customStatusText || HERO_BADGE_LABELS[nextState] || HERO_BADGE_LABELS.idle;
        }
    }

    function triggerGreetingSequence() {
        if (state.isRequestPending || state.isSpeaking) return;
        setDoctorState("greeting");
        state.timers.greeting = setTimeout(() => {
            if (!state.isRequestPending && !state.isSpeaking && state.doctorState === "greeting") {
                setDoctorState("idle");
            }
        }, 3200);
    }

    function triggerCompletedSequence() {
        setDoctorState("completed");
        state.timers.completed = setTimeout(() => {
            if (!state.isRequestPending && !state.isSpeaking && state.doctorState === "completed") {
                if (state.activeMessageDoctorEl) {
                    state.activeMessageDoctorEl.setAttribute("data-doctor-state", "idle");
                    state.activeMessageDoctorEl = null;
                }
                setDoctorState("idle");
            }
        }, 900);
    }

    function stopSpeakingAnimation() {
        if (state.timers.speaking) {
            clearTimeout(state.timers.speaking);
            state.timers.speaking = null;
        }
        state.isSpeaking = false;
    }

    /* ----------------------------------------------------------------------
       Theme & Sidebar Management
       ---------------------------------------------------------------------- */

    function applyTheme(theme) {
        const resolved = theme === "dark" ? "dark" : "light";
        document.documentElement.setAttribute("data-theme", resolved);
        dom.themeIcon.className = resolved === "dark" ? "fa-solid fa-sun" : "fa-solid fa-moon";
        try {
            localStorage.setItem(STORAGE_KEYS.THEME, resolved);
        } catch {
            // Ignore
        }
    }

    function toggleTheme() {
        const current = document.documentElement.getAttribute("data-theme");
        applyTheme(current === "dark" ? "light" : "dark");
    }

    function toggleDesktopSidebar() {
        const collapsed = dom.appShell.classList.toggle("sidebar-collapsed");
        try {
            localStorage.setItem(STORAGE_KEYS.SIDEBAR_COLLAPSED, collapsed ? "1" : "0");
        } catch {
            // Ignore
        }
    }

    function setMobileSidebarOpen(open) {
        dom.appShell.classList.toggle("mobile-sidebar-open", open);
    }

    /* ----------------------------------------------------------------------
       User Profile & Logout
       ---------------------------------------------------------------------- */

    function updateUserProfileUI(user) {
        if (!user) return;
        const initials = (user.name || "U").trim().charAt(0).toUpperCase() || "U";
        if (dom.userAvatarInitials) dom.userAvatarInitials.textContent = initials;
        if (dom.userDisplayName) dom.userDisplayName.textContent = user.name || "Patient";
        if (dom.userDisplayEmail) dom.userDisplayEmail.textContent = user.email || "";
        if (dom.modalAccountEmail) dom.modalAccountEmail.textContent = user.email || "";
    }

    async function loadCurrentUser() {
        const res = await apiRequest("/api/me");
        if (!res.ok) throw new Error("Failed to load user profile");
        const user = await res.json();
        state.currentUser = user;
        updateUserProfileUI(user);
        return user;
    }

    async function handleLogout() {
        abortInFlightRequest();
        stopSpeakingAnimation();
        try {
            const res = await apiRequest("/logout", { method: "POST" });
            const data = await res.json().catch(() => ({}));
            window.location.href = data.redirect || "/login";
        } catch {
            window.location.href = "/login";
        }
    }

    /* ----------------------------------------------------------------------
       SQLite Conversation & History Management
       ---------------------------------------------------------------------- */

    async function refreshConversations() {
        const res = await apiRequest("/api/conversations");
        if (!res.ok) return;
        const data = await res.json();
        state.conversations = Array.isArray(data.conversations) ? data.conversations : [];
        renderChatHistory();
    }

    function renderChatHistory() {
        const query = state.searchQuery.trim().toLowerCase();
        const filtered = state.conversations.filter((chat) => {
            if (!query) return true;
            return (chat.title || "").toLowerCase().includes(query);
        });

        dom.chatHistoryList.innerHTML = "";

        if (filtered.length === 0) {
            const emptyLi = document.createElement("li");
            emptyLi.className = "history-empty";
            emptyLi.textContent = query ? "No matching conversations" : "No conversations yet";
            dom.chatHistoryList.appendChild(emptyLi);
            return;
        }

        for (const chat of filtered) {
            const li = document.createElement("li");
            li.className = "history-item" + (chat.id === state.activeChatId ? " is-active" : "");
            li.setAttribute("role", "button");
            li.setAttribute("tabindex", "0");

            const icon = document.createElement("i");
            icon.className = "fa-regular fa-message history-item-icon";
            icon.setAttribute("aria-hidden", "true");

            const content = document.createElement("div");
            content.className = "history-item-content";

            const title = document.createElement("span");
            title.className = "history-item-title";
            title.textContent = chat.title || "New Conversation";

            const time = document.createElement("span");
            time.className = "history-item-time";
            time.textContent = formatRelativeDay(chat.updated_at || chat.created_at);

            content.append(title, time);

            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "history-delete-btn";
            delBtn.setAttribute("aria-label", "Delete conversation");
            delBtn.title = "Delete conversation";
            delBtn.innerHTML = '<i class="fa-solid fa-trash-can"></i>';
            delBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                deleteConversation(chat.id);
            });

            li.append(icon, content, delBtn);

            const openChat = () => {
                selectConversation(chat.id);
                setMobileSidebarOpen(false);
            };

            li.addEventListener("click", openChat);
            li.addEventListener("keydown", (e) => {
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    openChat();
                }
            });

            dom.chatHistoryList.appendChild(li);
        }
    }

    async function selectConversation(convId) {
        if (state.isRequestPending) {
            abortInFlightRequest();
        }
        stopSpeakingAnimation();
        state.activeMessageDoctorEl = null;

        try {
            const res = await apiRequest(`/api/conversations/${convId}/messages`);
            if (!res.ok) {
                state.activeChatId = null;
                state.activeMessages = [];
                saveActiveConversationPointer(null);
                renderChatHistory();
                renderActiveView();
                triggerGreetingSequence();
                return;
            }
            const data = await res.json();
            state.activeChatId = convId;
            state.activeMessages = Array.isArray(data.messages) ? data.messages : [];
            saveActiveConversationPointer(convId);
            renderChatHistory();
            renderActiveView();
            setDoctorState("idle");
        } catch {
            // Keep UI stable on transient network failure
        }
    }

    async function deleteConversation(convId) {
        if (convId === state.activeChatId && state.isRequestPending) {
            abortInFlightRequest();
        }

        try {
            const res = await apiRequest(`/api/conversations/${convId}`, { method: "DELETE" });
            if (!res.ok) return;

            state.conversations = state.conversations.filter((c) => c.id !== convId);
            if (state.activeChatId === convId) {
                state.activeChatId = null;
                state.activeMessages = [];
                saveActiveConversationPointer(null);
                renderActiveView();
                triggerGreetingSequence();
            }
            renderChatHistory();
        } catch {
            // Ignore transient failures
        }
    }

    async function startNewChat() {
        if (state.isRequestPending) {
            abortInFlightRequest();
        }
        stopSpeakingAnimation();
        state.activeMessageDoctorEl = null;
        setMobileSidebarOpen(false);

        try {
            const res = await apiRequest("/api/conversations", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ title: "New Conversation" })
            });
            if (res.ok) {
                const data = await res.json();
                if (data.conversation) {
                    state.conversations.unshift(data.conversation);
                    state.activeChatId = data.conversation.id;
                    state.activeMessages = [];
                    saveActiveConversationPointer(state.activeChatId);
                    renderChatHistory();
                    renderActiveView();
                    triggerGreetingSequence();
                    dom.messageInput.focus();
                    return;
                }
            }
        } catch {
            // Fallback to client welcome state
        }

        state.activeChatId = null;
        state.activeMessages = [];
        saveActiveConversationPointer(null);
        renderChatHistory();
        renderActiveView();
        triggerGreetingSequence();
        dom.messageInput.focus();
    }

    /* ----------------------------------------------------------------------
       Chat Message Rendering & Actions (Copy / Regenerate)
       ---------------------------------------------------------------------- */

    function renderActiveView() {
        if (!state.activeMessages || state.activeMessages.length === 0) {
            dom.welcomeScreen.classList.remove("is-hidden");
            dom.chatArea.classList.add("is-hidden");
            dom.messagesContainer.innerHTML = "";
            updateScrollBottomButton();
            return;
        }

        dom.welcomeScreen.classList.add("is-hidden");
        dom.chatArea.classList.remove("is-hidden");
        dom.messagesContainer.innerHTML = "";

        state.activeMessages.forEach((msg, idx) => {
            const row = buildMessageRow(msg, idx, state.activeMessages);
            dom.messagesContainer.appendChild(row);
        });

        scrollToBottom(false);
    }

    function buildMessageRow(msg, index, allMessages) {
        const isUser = msg.role === "user";
        const row = document.createElement("article");
        row.className = `message-row ${isUser ? "user" : "assistant"}${msg.isError ? " is-error" : ""}`;
        row.dataset.messageId = String(msg.id || "");

        const avatarWrap = document.createElement("div");
        avatarWrap.className = "msg-avatar";
        if (isUser) {
            avatarWrap.innerHTML = '<i class="fa-solid fa-user" aria-hidden="true"></i>';
        } else {
            avatarWrap.appendChild(createDoctorElement("idle"));
        }

        const bodyWrap = document.createElement("div");
        bodyWrap.className = "msg-body-wrap";

        const meta = document.createElement("div");
        meta.className = "msg-meta";
        const sender = document.createElement("span");
        sender.className = "msg-sender";
        sender.textContent = isUser ? (state.currentUser?.name || "You") : "AI Health Assistant";
        const time = document.createElement("time");
        time.textContent = formatTime(msg.created_at || msg.timestamp);
        meta.append(sender, time);

        const bubble = document.createElement("div");
        bubble.className = "msg-bubble";

        const content = document.createElement("div");
        content.className = "msg-content";
        const textValue = msg.content !== undefined ? msg.content : msg.text;
        if (isUser) {
            content.innerHTML = `<p>${escapeHtml(textValue).replace(/\n/g, "<br>")}</p>`;
        } else {
            content.innerHTML = formatMedicalResponse(textValue);
        }
        bubble.appendChild(content);

        bodyWrap.append(meta, bubble);

        if (!isUser && !msg.isError) {
            bodyWrap.appendChild(createAssistantActions(msg, index, allMessages));
        }

        row.append(avatarWrap, bodyWrap);
        return row;
    }

    function createAssistantActions(msg, index, allMessages) {
        const actions = document.createElement("div");
        actions.className = "msg-actions";
        const textValue = msg.content !== undefined ? msg.content : msg.text;

        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "msg-action-btn";
        copyBtn.innerHTML = '<i class="fa-regular fa-copy"></i><span>Copy</span>';
        copyBtn.addEventListener("click", () => handleCopyText(textValue, copyBtn));
        actions.appendChild(copyBtn);

        const prevUserMsg = findPrecedingUserMessage(allMessages, index);
        if (prevUserMsg) {
            const prevText = prevUserMsg.content !== undefined ? prevUserMsg.content : prevUserMsg.text;
            const regenBtn = document.createElement("button");
            regenBtn.type = "button";
            regenBtn.className = "msg-action-btn";
            regenBtn.innerHTML = '<i class="fa-solid fa-rotate-right"></i><span>Regenerate</span>';
            regenBtn.addEventListener("click", () => handleRegenerate(prevText));
            actions.appendChild(regenBtn);
        }

        return actions;
    }

    function findPrecedingUserMessage(messages, assistantIdx) {
        for (let i = assistantIdx - 1; i >= 0; i--) {
            if (messages[i].role === "user") {
                return messages[i];
            }
        }
        return null;
    }

    async function handleCopyText(text, btn) {
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(text);
            } else {
                const temp = document.createElement("textarea");
                temp.value = text;
                temp.style.position = "fixed";
                temp.style.opacity = "0";
                document.body.appendChild(temp);
                temp.select();
                document.execCommand("copy");
                document.body.removeChild(temp);
            }
            btn.classList.add("is-copied");
            btn.innerHTML = '<i class="fa-solid fa-check"></i><span>Copied</span>';
            setTimeout(() => {
                btn.classList.remove("is-copied");
                btn.innerHTML = '<i class="fa-regular fa-copy"></i><span>Copy</span>';
            }, 1800);
        } catch {
            // Ignore clipboard errors
        }
    }

    /* ----------------------------------------------------------------------
       Sending Messages to /get & Synchronized Doctor Animation Flow
       ---------------------------------------------------------------------- */

    function createThinkingAssistantRow() {
        const row = document.createElement("article");
        row.className = "message-row assistant is-pending";

        const avatarWrap = document.createElement("div");
        avatarWrap.className = "msg-avatar";
        const doctorEl = createDoctorElement("thinking");
        avatarWrap.appendChild(doctorEl);

        const bodyWrap = document.createElement("div");
        bodyWrap.className = "msg-body-wrap";

        const meta = document.createElement("div");
        meta.className = "msg-meta";
        meta.innerHTML = `<span class="msg-sender">AI Health Assistant</span><time>${escapeHtml(formatTime())}</time>`;

        const bubble = document.createElement("div");
        bubble.className = "msg-bubble";
        bubble.innerHTML = `
            <div class="msg-content">
                <div class="thinking-status-row">
                    <div class="typing-dots" aria-hidden="true">
                        <span></span><span></span><span></span>
                    </div>
                    <span>Thinking about your question...</span>
                </div>
            </div>
        `;

        bodyWrap.append(meta, bubble);
        row.append(avatarWrap, bodyWrap);

        return { row, doctorEl, contentEl: bubble.querySelector(".msg-content"), bodyWrap };
    }

    function displayResponseWithSpeakingAnimation(answerText, targetContentEl, onComplete) {
        stopSpeakingAnimation();

        const prefersReduced =
            window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

        if (!state.streamSpeech || prefersReduced || answerText.length < 18) {
            setDoctorState("speaking");
            targetContentEl.innerHTML = formatMedicalResponse(answerText);
            scrollToBottom(true);

            state.isSpeaking = true;
            state.timers.speaking = setTimeout(() => {
                state.isSpeaking = false;
                onComplete();
            }, prefersReduced ? 100 : 750);
            return;
        }

        state.isSpeaking = true;
        setDoctorState("speaking");

        const tokens = answerText.split(/(\s+)/);
        const totalTokens = tokens.length;
        const targetDurationMs = Math.min(4000, Math.max(1100, answerText.length * 16));
        const intervalMs = 36;
        const totalSteps = Math.max(1, Math.round(targetDurationMs / intervalMs));
        const tokensPerStep = Math.max(1, Math.ceil(totalTokens / totalSteps));

        let currentIdx = 0;

        function step() {
            if (!state.isSpeaking) return;

            currentIdx = Math.min(totalTokens, currentIdx + tokensPerStep);
            const partialText = tokens.slice(0, currentIdx).join("");
            targetContentEl.innerHTML = formatMedicalResponse(partialText);

            if (isNearBottom()) {
                scrollToBottom(false);
            }

            if (currentIdx < totalTokens) {
                state.timers.speaking = setTimeout(step, intervalMs);
            } else {
                state.isSpeaking = false;
                state.timers.speaking = null;
                onComplete();
            }
        }

        step();
    }

    async function fetchMedicalAnswer(userMessage, conversationId, signal) {
        const params = new URLSearchParams({ msg: userMessage });
        if (conversationId !== null && conversationId !== undefined) {
            params.set("conversation_id", String(conversationId));
        }

        const response = await apiRequest("/get", {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded"
            },
            body: params,
            signal
        });

        if (!response.ok) {
            const errPayload = await response.json().catch(() => null);
            throw new Error(errPayload?.error || `HTTP ${response.status}`);
        }

        const returnedConvId = response.headers.get("X-Conversation-Id");
        const answer = await response.text();
        return {
            answer,
            conversationId: returnedConvId ? Number(returnedConvId) : conversationId
        };
    }

    function abortInFlightRequest() {
        if (state.activeAbortController) {
            state.activeAbortController.abort();
            state.activeAbortController = null;
        }
        state.isRequestPending = false;
        updateComposerControls();
    }

    async function sendUserMessage(rawMessage) {
        const userMessage = rawMessage.trim();
        if (!userMessage || state.isRequestPending) return;

        stopSpeakingAnimation();

        const userMsgObj = {
            id: "local_" + Date.now(),
            role: "user",
            content: userMessage,
            created_at: new Date().toISOString()
        };
        state.activeMessages.push(userMsgObj);

        dom.welcomeScreen.classList.add("is-hidden");
        dom.chatArea.classList.remove("is-hidden");

        const userRow = buildMessageRow(userMsgObj, state.activeMessages.length - 1, state.activeMessages);
        dom.messagesContainer.appendChild(userRow);

        dom.messageInput.value = "";
        autoResizeTextarea();

        state.isRequestPending = true;
        updateComposerControls();

        const pending = createThinkingAssistantRow();
        state.activeMessageDoctorEl = pending.doctorEl;
        dom.messagesContainer.appendChild(pending.row);
        scrollToBottom(true);

        setDoctorState("listening", "Got your question...");
        await new Promise((resolve) => {
            state.timers.listenTransition = setTimeout(resolve, 260);
        });

        if (!state.isRequestPending) return;
        setDoctorState("thinking");

        const controller = new AbortController();
        state.activeAbortController = controller;

        try {
            const result = await fetchMedicalAnswer(userMessage, state.activeChatId, controller.signal);
            state.activeAbortController = null;
            state.isRequestPending = false;
            updateComposerControls();

            if (result.conversationId) {
                state.activeChatId = result.conversationId;
                saveActiveConversationPointer(state.activeChatId);
            }

            const botMsgObj = {
                id: "local_bot_" + Date.now(),
                role: "assistant",
                content: result.answer,
                created_at: new Date().toISOString(),
                isError: false
            };
            state.activeMessages.push(botMsgObj);

            pending.row.classList.remove("is-pending");
            pending.row.dataset.messageId = botMsgObj.id;

            // Refresh sidebar conversation titles & timestamps from SQLite
            refreshConversations();

            displayResponseWithSpeakingAnimation(result.answer, pending.contentEl, () => {
                const actions = createAssistantActions(
                    botMsgObj,
                    state.activeMessages.length - 1,
                    state.activeMessages
                );
                pending.bodyWrap.appendChild(actions);
                scrollToBottom(true);
                triggerCompletedSequence();
            });
        } catch (err) {
            state.activeAbortController = null;
            state.isRequestPending = false;
            updateComposerControls();

            if (err.name === "AbortError") {
                pending.row.remove();
                setDoctorState("idle");
                return;
            }

            const errorMsg =
                err.message && !err.message.startsWith("HTTP ")
                    ? err.message
                    : "Unable to reach the medical assistant right now. Please try again.";

            pending.row.classList.remove("is-pending");
            pending.row.classList.add("is-error");
            pending.contentEl.innerHTML = formatMedicalResponse(errorMsg);
            state.activeMessageDoctorEl.setAttribute("data-doctor-state", "idle");
            state.activeMessageDoctorEl = null;
            setDoctorState("idle");
            refreshConversations();
        }
    }

    async function handleRegenerate(userPromptText) {
        if (!userPromptText || state.isRequestPending) return;
        await sendUserMessage(userPromptText);
    }

    /* ----------------------------------------------------------------------
       Composer, Scroll & Modal Helpers
       ---------------------------------------------------------------------- */

    function autoResizeTextarea() {
        const el = dom.messageInput;
        el.style.height = "auto";
        el.style.height = Math.min(el.scrollHeight, 160) + "px";
    }

    function updateComposerControls() {
        const hasText = dom.messageInput.value.trim().length > 0;
        dom.sendBtn.disabled = !hasText || state.isRequestPending;
        dom.sendBtn.classList.toggle("is-loading", state.isRequestPending);
    }

    function isNearBottom() {
        const el = dom.workspaceBody;
        return el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    }

    function scrollToBottom(smooth = true) {
        dom.workspaceBody.scrollTo({
            top: dom.workspaceBody.scrollHeight,
            behavior: smooth ? "smooth" : "auto"
        });
    }

    function updateScrollBottomButton() {
        const onChat = !dom.chatArea.classList.contains("is-hidden");
        const shouldShow = onChat && !isNearBottom();
        dom.scrollBottomBtn.classList.toggle("is-hidden", !shouldShow);
    }

    function openSettingsModal() {
        dom.settingsModal.classList.remove("is-hidden");
    }

    function closeSettingsModal() {
        dom.settingsModal.classList.add("is-hidden");
    }

    /* ----------------------------------------------------------------------
       Event Bindings & Initialization
       ---------------------------------------------------------------------- */

    function bindEvents() {
        dom.sidebarCollapseBtn.addEventListener("click", toggleDesktopSidebar);
        dom.mobileMenuBtn.addEventListener("click", () => {
            const isOpen = dom.appShell.classList.contains("mobile-sidebar-open");
            setMobileSidebarOpen(!isOpen);
        });
        dom.sidebarBackdrop.addEventListener("click", () => setMobileSidebarOpen(false));

        dom.newChatBtn.addEventListener("click", startNewChat);
        dom.headerNewChatBtn.addEventListener("click", startNewChat);
        dom.brandLogo.addEventListener("click", (e) => {
            e.preventDefault();
            startNewChat();
        });

        dom.searchChatsInput.addEventListener("input", (e) => {
            state.searchQuery = e.target.value;
            renderChatHistory();
        });

        dom.themeToggleBtn.addEventListener("click", toggleTheme);
        dom.modalThemeBtn.addEventListener("click", toggleTheme);

        if (dom.logoutBtn) dom.logoutBtn.addEventListener("click", handleLogout);
        if (dom.modalLogoutBtn) dom.modalLogoutBtn.addEventListener("click", handleLogout);

        dom.settingsBtn.addEventListener("click", openSettingsModal);
        dom.closeSettingsBtn.addEventListener("click", closeSettingsModal);
        dom.settingsModal.addEventListener("click", (e) => {
            if (e.target === dom.settingsModal) closeSettingsModal();
        });
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape") {
                closeSettingsModal();
                setMobileSidebarOpen(false);
            }
        });

        dom.settingStreamSpeech.addEventListener("change", (e) => {
            state.streamSpeech = e.target.checked;
            try {
                localStorage.setItem(STORAGE_KEYS.STREAM_SPEECH, state.streamSpeech ? "1" : "0");
            } catch {
                // Ignore
            }
        });

        dom.suggestionGrid.addEventListener("click", (e) => {
            const card = e.target.closest(".suggestion-card");
            if (!card) return;
            const prompt = card.getAttribute("data-prompt");
            if (prompt) sendUserMessage(prompt);
        });

        dom.healthTopicsList.addEventListener("click", (e) => {
            const topic = e.target.closest(".topic-item");
            if (!topic) return;
            const prompt = topic.getAttribute("data-prompt");
            if (prompt) {
                setMobileSidebarOpen(false);
                sendUserMessage(prompt);
            }
        });

        dom.heroDoctorSlot.addEventListener("click", () => {
            if (!state.isRequestPending && !state.isSpeaking) {
                triggerGreetingSequence();
            }
        });

        dom.messageInput.addEventListener("input", () => {
            autoResizeTextarea();
            updateComposerControls();

            if (!state.isRequestPending && !state.isSpeaking) {
                if (dom.messageInput.value.trim().length > 0) {
                    if (state.doctorState !== "listening") {
                        setDoctorState("listening");
                    }
                } else if (state.doctorState === "listening") {
                    setDoctorState("idle");
                }
            }
        });

        dom.messageInput.addEventListener("blur", () => {
            if (!state.isRequestPending && !state.isSpeaking && state.doctorState === "listening") {
                if (dom.messageInput.value.trim().length === 0) {
                    setDoctorState("idle");
                }
            }
        });

        dom.messageInput.addEventListener("keydown", (e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
                e.preventDefault();
                if (!dom.sendBtn.disabled) {
                    dom.chatForm.requestSubmit();
                }
            }
        });

        dom.chatForm.addEventListener("submit", (e) => {
            e.preventDefault();
            sendUserMessage(dom.messageInput.value);
        });

        dom.workspaceBody.addEventListener("scroll", updateScrollBottomButton);
        dom.scrollBottomBtn.addEventListener("click", () => scrollToBottom(true));
    }

    async function init() {
        dom.headerDoctorSlot.appendChild(createDoctorElement("idle"));
        dom.heroDoctorSlot.appendChild(createDoctorElement("idle"));

        try {
            const savedTheme = localStorage.getItem(STORAGE_KEYS.THEME);
            if (savedTheme === "dark" || savedTheme === "light") {
                applyTheme(savedTheme);
            } else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
                applyTheme("dark");
            }

            if (localStorage.getItem(STORAGE_KEYS.SIDEBAR_COLLAPSED) === "1") {
                dom.appShell.classList.add("sidebar-collapsed");
            }

            const savedStream = localStorage.getItem(STORAGE_KEYS.STREAM_SPEECH);
            if (savedStream === "0") {
                state.streamSpeech = false;
                dom.settingStreamSpeech.checked = false;
            }
        } catch {
            // Ignore
        }

        bindEvents();
        updateComposerControls();

        try {
            await loadCurrentUser();
            await refreshConversations();

            const savedConvId = loadActiveConversationPointer();
            if (savedConvId && state.conversations.some((c) => c.id === savedConvId)) {
                await selectConversation(savedConvId);
                if (state.activeMessages.length === 0) {
                    triggerGreetingSequence();
                }
            } else {
                renderActiveView();
                triggerGreetingSequence();
            }
        } catch {
            // loadCurrentUser handles 401 redirect
        }
    }

    document.addEventListener("DOMContentLoaded", init);
})();
