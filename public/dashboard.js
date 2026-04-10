const TIME_SLOTS = [
    "7:00 AM", "8:00 AM", "9:00 AM", "10:00 AM", "11:00 AM", "12:00 PM",
    "1:00 PM", "2:00 PM", "3:00 PM", "4:00 PM", "5:00 PM", "6:00 PM",
    "7:00 PM", "8:00 PM"
];

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const dashboardConfig = window.classGuardDashboard || { isAdmin: false, isPublicView: true };
const canManage = Boolean(dashboardConfig.isAdmin && !dashboardConfig.isPublicView);

let currentDept = "css";
let rooms = [];
let scheduleDraft = null;
let scheduleRoom = null;

async function fetchJson(url, options = {}) {
    const response = await fetch(url, {
        headers: {
            "Content-Type": "application/json",
            ...(options.headers || {})
        },
        ...options
    });

    const contentType = response.headers.get("content-type") || "";
    const payload = contentType.includes("application/json") ? await response.json() : await response.text();

    if (!response.ok) {
        const message = typeof payload === "object" && payload && payload.error
            ? payload.error
            : `Request failed (${response.status})`;
        throw new Error(message);
    }

    return payload;
}

function showInlineError(elementId, message) {
    const el = document.getElementById(elementId);
    if (!el) return;
    if (!message) {
        el.style.display = "none";
        el.textContent = "";
        return;
    }
    el.style.display = "block";
    el.textContent = message;
}

function updateStats(roomList) {
    const occupied = roomList.filter((room) => room.status === "occupied").length;
    const available = roomList.filter((room) => room.status === "available").length;
    const availabilityRate = roomList.length ? Math.round((available / roomList.length) * 100) : 0;

    document.getElementById("stat-total").textContent = String(roomList.length);
    document.getElementById("stat-vacant").textContent = String(available);
    document.getElementById("stat-occupied").textContent = String(occupied);
    document.getElementById("stat-availability-rate").textContent = `${availabilityRate}%`;
}

function renderRooms() {
    const grid = document.getElementById("classroom-grid");
    const searchTerm = (document.getElementById("search-input")?.value || "").toLowerCase().trim();

    updateStats(rooms);

    const filtered = rooms.filter((room) => {
        const haystack = `${room.name} ${room.section} ${room.status}`.toLowerCase();
        return !searchTerm || haystack.includes(searchTerm);
    });

    if (!filtered.length) {
        grid.innerHTML = `
            <div id="no-results-message">
                <i class="fas fa-search"></i>
                <p>No rooms found for "${searchTerm}"</p>
            </div>
        `;
        return;
    }

    grid.innerHTML = filtered.map((room) => {
        const badgeClass = room.status === "available" ? "available" : "occupied";
        const scheduleLabel = room.scheduleCount > 0 ? "Configured" : "None";

        return `
            <div class="classroom-card-large classroom-card fade-in" data-room-id="${room.id}">
                <div class="classroom-header-large">
                    <div>
                        <div class="classroom-name-large">${room.name}</div>
                        <div class="classroom-datetime-large">
                            <i class="fas fa-users"></i> ${room.section}
                        </div>
                    </div>
                    <span class="status-badge ${badgeClass}">${room.status}</span>
                </div>

                <div class="classroom-metrics-large">
                    <div class="metric-large">
                        <div class="metric-icon-large"><i class="fas fa-door-open"></i></div>
                        <div class="metric-data-large">
                            <div class="metric-label-large">Availability</div>
                            <div class="metric-value-large">${room.status === "available" ? "Vacant" : "Occupied"}</div>
                        </div>
                    </div>
                    <div class="metric-large">
                        <div class="metric-icon-large"><i class="fas fa-users"></i></div>
                        <div class="metric-data-large">
                            <div class="metric-label-large">Section</div>
                            <div class="metric-value-large">${room.section}</div>
                        </div>
                    </div>
                    <div class="metric-large">
                        <div class="metric-icon-large"><i class="fas fa-chair"></i></div>
                        <div class="metric-data-large">
                            <div class="metric-label-large">Capacity</div>
                            <div class="metric-value-large">${room.capacity}</div>
                        </div>
                    </div>
                    <div class="metric-large">
                        <div class="metric-icon-large"><i class="fas fa-calendar-alt"></i></div>
                        <div class="metric-data-large">
                            <div class="metric-label-large">Schedule</div>
                            <div class="metric-value-large">${scheduleLabel}</div>
                        </div>
                    </div>
                </div>

                <div class="classroom-actions-large">
                    <button class="action-btn-large" data-view-schedule="${room.id}">
                        <i class="fas fa-calendar-alt"></i>
                        ${canManage ? "View / Edit Schedule" : "View Schedule"}
                    </button>
                    ${canManage ? `
                        <div style="display:flex; gap:0.6rem; margin-top:0.6rem;">
                            <button class="action-btn-large" style="width:100%;" data-edit-room="${room.id}">
                                <i class="fas fa-pen"></i>
                                Edit
                            </button>
                            <button class="action-btn-large" style="width:100%; border-color: rgba(255,255,255,0.35); background: rgba(229, 62, 62, 0.25);" data-delete-room="${room.id}">
                                <i class="fas fa-trash"></i>
                                Delete
                            </button>
                        </div>
                    ` : ""}
                </div>
            </div>
        `;
    }).join("");

    grid.querySelectorAll("[data-view-schedule]").forEach((button) => {
        button.addEventListener("click", async () => {
            const roomId = Number(button.getAttribute("data-view-schedule"));
            await openSchedule(roomId);
        });
    });

    if (canManage) {
        grid.querySelectorAll("[data-edit-room]").forEach((button) => {
            button.addEventListener("click", () => {
                const roomId = Number(button.getAttribute("data-edit-room"));
                const room = rooms.find((r) => r.id === roomId);
                if (room) openRoomModal(room);
            });
        });

        grid.querySelectorAll("[data-delete-room]").forEach((button) => {
            button.addEventListener("click", async () => {
                const roomId = Number(button.getAttribute("data-delete-room"));
                const room = rooms.find((r) => r.id === roomId);
                const label = room ? room.name : "this room";
                if (!confirm(`Delete ${label}? This also removes its schedule.`)) return;
                await fetchJson(`/api/rooms/${roomId}`, { method: "DELETE" });
                await loadRooms();
            });
        });
    }
}

function showScheduleModal() {
    document.getElementById("schedule-modal").classList.add("active");
}

function hideScheduleModal() {
    document.getElementById("schedule-modal").classList.remove("active");
    scheduleDraft = null;
    scheduleRoom = null;
    const title = document.getElementById("schedule-modal-title");
    if (title) title.textContent = "Room Schedule";
    const content = document.getElementById("schedule-content");
    if (content) content.innerHTML = "";
}

function renderSchedule(schedule) {
    const container = document.getElementById("schedule-content");
    if (!container) return;

    container.innerHTML = TIME_SLOTS.map((slot) => {
        const row = Array.isArray(schedule[slot]) ? schedule[slot] : Array(DAYS.length).fill("Free");
        const cells = row.map((value, dayIndex) => {
            const normalized = value && String(value).trim() ? String(value).trim() : "Free";
            const occupied = normalized !== "Free" ? "occupied" : "";
            const editable = canManage ? "editable" : "";
            return `<div class="schedule-cell ${occupied} ${editable}" data-slot="${slot}" data-day="${dayIndex}">${normalized}</div>`;
        }).join("");

        return `
            <div class="schedule-row">
                <div class="schedule-time">${slot}</div>
                ${cells}
            </div>
        `;
    }).join("");
}

async function openSchedule(roomId) {
    const payload = await fetchJson(`/api/rooms/${roomId}/schedule`);
    scheduleRoom = payload.room;
    scheduleDraft = payload.schedule;
    document.getElementById("schedule-modal-title").textContent = `${payload.room.name} Schedule`;
    renderSchedule(scheduleDraft);
    showScheduleModal();
}

function openRoomModal(room = null) {
    showInlineError("room-form-error", "");
    const modal = document.getElementById("room-modal");
    if (!modal) return;
    const title = document.getElementById("room-modal-title");
    const idInput = document.getElementById("room-id");
    const nameInput = document.getElementById("room-name");
    const sectionInput = document.getElementById("room-section");
    const capacityInput = document.getElementById("room-capacity");

    if (room) {
        title.textContent = "Edit Room";
        idInput.value = String(room.id);
        nameInput.value = room.name || "";
        sectionInput.value = room.section || "N/A";
        capacityInput.value = String(room.capacity || 40);
    } else {
        title.textContent = "Add Room";
        idInput.value = "";
        nameInput.value = "";
        sectionInput.value = "N/A";
        capacityInput.value = "40";
    }

    modal.classList.add("active");
}

function closeRoomModal() {
    const modal = document.getElementById("room-modal");
    if (!modal) return;
    modal.classList.remove("active");
}

async function loadDepartments() {
    const payload = await fetchJson("/api/departments");
    const deptMap = new Map((payload.departments || []).map((d) => [String(d.code), d]));

    document.querySelectorAll(".menu-item[data-dept]").forEach((item) => {
        const code = item.getAttribute("data-dept");
        const record = deptMap.get(code);
        const span = item.querySelector("span");
        if (record && span) span.textContent = record.label;
    });

    const currentLabel = deptMap.get(currentDept)?.label;
    if (currentLabel) {
        const currentDeptLabel = document.getElementById("current-dept");
        if (currentDeptLabel) currentDeptLabel.textContent = currentLabel;
    }
}

async function loadRooms() {
    const payload = await fetchJson(`/api/departments/${currentDept}/rooms`);
    rooms = Array.isArray(payload.rooms) ? payload.rooms : [];
    renderRooms();
}

async function handleDepartmentSwitch(dept) {
    currentDept = dept;
    const searchInput = document.getElementById("search-input");
    if (searchInput) searchInput.value = "";

    try {
        await loadDepartments();
        await loadRooms();
    } catch (error) {
        console.error(error);
        alert(error.message);
    }
}

function showLogoutModal() {
    document.getElementById("logout-modal")?.classList.add("active");
}

function hideLogoutModal() {
    document.getElementById("logout-modal")?.classList.remove("active");
}

function setupEventListeners() {
    document.querySelectorAll(".menu-item[data-dept]").forEach((item) => {
        item.addEventListener("click", async function () {
            document.querySelectorAll(".menu-item[data-dept]").forEach((i) => i.classList.remove("active"));
            this.classList.add("active");
            await handleDepartmentSwitch(this.getAttribute("data-dept"));
        });
    });

    const searchInput = document.getElementById("search-input");
    if (searchInput) {
        searchInput.addEventListener("input", renderRooms);
        searchInput.addEventListener("keydown", (e) => {
            if (e.key === "Escape") {
                searchInput.value = "";
                renderRooms();
            }
        });
    }

    document.getElementById("close-schedule")?.addEventListener("click", hideScheduleModal);
    document.getElementById("schedule-modal")?.addEventListener("click", (e) => {
        if (e.target && e.target.id === "schedule-modal") hideScheduleModal();
    });

    if (canManage) {
        document.getElementById("add-room-btn")?.addEventListener("click", () => openRoomModal(null));

        document.getElementById("close-room")?.addEventListener("click", closeRoomModal);
        document.getElementById("cancel-room")?.addEventListener("click", closeRoomModal);
        document.getElementById("room-modal")?.addEventListener("click", (e) => {
            if (e.target && e.target.id === "room-modal") closeRoomModal();
        });

        document.getElementById("room-form")?.addEventListener("submit", async (e) => {
            e.preventDefault();
            showInlineError("room-form-error", "");

            const roomId = document.getElementById("room-id")?.value?.trim();
            const name = document.getElementById("room-name")?.value?.trim();
            const section = document.getElementById("room-section")?.value?.trim() || "N/A";
            const capacity = Number(document.getElementById("room-capacity")?.value || 40);

            try {
                if (!name) throw new Error("Room name is required.");
                if (!Number.isFinite(capacity) || capacity <= 0) throw new Error("Capacity must be a positive number.");

                if (roomId) {
                    await fetchJson(`/api/rooms/${Number(roomId)}`, {
                        method: "PATCH",
                        body: JSON.stringify({ name, section, capacity })
                    });
                } else {
                    await fetchJson("/api/rooms", {
                        method: "POST",
                        body: JSON.stringify({ deptCode: currentDept, name, section, capacity })
                    });
                }

                closeRoomModal();
                await loadRooms();
            } catch (error) {
                showInlineError("room-form-error", error.message);
            }
        });

        document.getElementById("save-schedule")?.addEventListener("click", async () => {
            if (!scheduleRoom || !scheduleDraft) return;
            try {
                await fetchJson(`/api/rooms/${scheduleRoom.id}/schedule`, {
                    method: "PUT",
                    body: JSON.stringify({ schedule: scheduleDraft })
                });
                hideScheduleModal();
                await loadRooms();
            } catch (error) {
                alert(error.message);
            }
        });

        document.getElementById("schedule-content")?.addEventListener("click", (e) => {
            const cell = e.target?.closest?.(".schedule-cell.editable");
            if (!cell || !scheduleDraft) return;

            const slot = cell.getAttribute("data-slot");
            const day = Number(cell.getAttribute("data-day"));
            if (!slot || !Number.isFinite(day)) return;

            const current = (scheduleDraft[slot] || [])[day] || "Free";
            const input = prompt(`Enter class/section for ${slot} (${DAYS[day]}):`, current === "Free" ? "" : current);
            if (input === null) return;
            const normalized = String(input || "").trim() || "Free";

            if (!Array.isArray(scheduleDraft[slot])) scheduleDraft[slot] = Array(DAYS.length).fill("Free");
            scheduleDraft[slot][day] = normalized;

            cell.textContent = normalized;
            if (normalized !== "Free") cell.classList.add("occupied");
            else cell.classList.remove("occupied");
        });
    }

    if (dashboardConfig.isAdmin) {
        document.getElementById("logout-btn")?.addEventListener("click", (e) => {
            e.stopPropagation();
            showLogoutModal();
        });
        document.getElementById("cancel-logout")?.addEventListener("click", hideLogoutModal);
        document.getElementById("confirm-logout")?.addEventListener("click", () => {
            window.location.href = "/logout";
        });

        document.getElementById("logout-modal")?.addEventListener("click", (e) => {
            if (e.target && e.target.id === "logout-modal") hideLogoutModal();
        });
    }
}

async function init() {
    setupEventListeners();
    try {
        await loadDepartments();
        await loadRooms();
    } catch (error) {
        console.error(error);
        alert(error.message);
    }
}

document.addEventListener("DOMContentLoaded", init);
