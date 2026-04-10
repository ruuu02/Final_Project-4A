const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const mysql = require("mysql2/promise");
require("dotenv").config();

const app = express();

const PORT = Number(process.env.PORT) || 3000;
const DB_HOST = process.env.DB_HOST || "127.0.0.1";
const DB_PORT = Number(process.env.DB_PORT) || 3306;
const DB_USER = process.env.DB_USER || "root";
const DB_PASSWORD = process.env.DB_PASSWORD || "";
const DB_NAME = process.env.DB_NAME || "classguard";
const SESSION_SECRET = process.env.SESSION_SECRET || "change-this-secret";
const VERIFICATION_CODE_LENGTH = 6;
const VERIFICATION_WINDOW_MINUTES = Number(process.env.VERIFICATION_WINDOW_MINUTES) || 15;

const TIME_SLOTS = [
  "7:00 AM",
  "8:00 AM",
  "9:00 AM",
  "10:00 AM",
  "11:00 AM",
  "12:00 PM",
  "1:00 PM",
  "2:00 PM",
  "3:00 PM",
  "4:00 PM",
  "5:00 PM",
  "6:00 PM",
  "7:00 PM",
  "8:00 PM",
];

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

let pool;
let seededAdminEmails = new Set();

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));
app.use(
  session({
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: false,
      maxAge: 1000 * 60 * 60 * 8,
    },
  })
);

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

function normalizeEmail(email = "") {
  return email.trim().toLowerCase();
}

function normalizeText(value = "") {
  return value.trim();
}

function makeCode(length = VERIFICATION_CODE_LENGTH) {
  const min = 10 ** (length - 1);
  const max = (10 ** length) - 1;
  return String(Math.floor(Math.random() * (max - min + 1)) + min);
}

function requireAuth(req, res, next) {
  if (!req.session.user) {
    return res.redirect("/admin?error=Please login to continue.");
  }

  next();
}

function requireGuest(req, res, next) {
  if (req.session.user) {
    return res.redirect("/admin/dashboard");
  }

  next();
}

function isAdminUser(user) {
  if (!user) return false;

  const email = normalizeEmail(user.email || "");
  const role = normalizeText(user.role || "").toLowerCase();

  return role === "admin" || seededAdminEmails.has(email);
}

async function requireAdmin(req, res, next) {
  if (!req.session.user) {
    return res.redirect("/admin?error=Please login to continue.");
  }

  try {
    const user = await getUserById(req.session.user.id);

    if (!isAdminUser(user)) {
      req.session.destroy(() => {});
      return res.redirect("/admin?error=Admin access only.");
    }

    req.session.user = mapUserForSession(user);
    return next();
  } catch (error) {
    return next(error);
  }
}

function renderAuthPage(res, page, query = {}, extra = {}) {
  res.render(page, {
    error: query.error || "",
    success: query.success || "",
    ...extra,
  });
}

function saveSessionAndRedirect(req, res, location) {
  req.session.save((error) => {
    if (error) {
      console.error("Session save error:", error);
      return res.redirect("/login?error=Unable to keep you signed in right now.");
    }

    return res.redirect(location);
  });
}

async function initializeDatabase() {
  const adminPool = mysql.createPool({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    waitForConnections: true,
    connectionLimit: 10,
  });

  await adminPool.query(
    `CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\`
     CHARACTER SET utf8mb4
     COLLATE utf8mb4_unicode_ci`
  );
  await adminPool.end();

  pool = mysql.createPool({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    database: DB_NAME,
    waitForConnections: true,
    connectionLimit: 10,
    namedPlaceholders: true,
  });

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id INT AUTO_INCREMENT PRIMARY KEY,
      username VARCHAR(120) NOT NULL,
      email VARCHAR(190) NOT NULL UNIQUE,
      password_hash VARCHAR(255) NOT NULL,
      phone VARCHAR(40) DEFAULT '',
      department VARCHAR(80) DEFAULT 'CSS',
      role VARCHAR(120) DEFAULT '',
      language VARCHAR(20) DEFAULT 'en-US',
      theme VARCHAR(20) DEFAULT 'light',
      email_notifications TINYINT(1) NOT NULL DEFAULT 1,
      push_notifications TINYINT(1) NOT NULL DEFAULT 1,
      profile_image LONGTEXT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS pending_registrations (
      id INT AUTO_INCREMENT PRIMARY KEY,
      username VARCHAR(120) NOT NULL,
      email VARCHAR(190) NOT NULL UNIQUE,
      verification_code VARCHAR(12) NOT NULL,
      expires_at DATETIME NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS departments (
      code VARCHAR(20) PRIMARY KEY,
      label VARCHAR(160) NOT NULL
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS rooms (
      id INT AUTO_INCREMENT PRIMARY KEY,
      dept_code VARCHAR(20) NOT NULL,
      name VARCHAR(120) NOT NULL,
      section VARCHAR(80) NOT NULL DEFAULT 'N/A',
      capacity INT NOT NULL DEFAULT 40,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_room_name_dept (dept_code, name),
      CONSTRAINT fk_rooms_department FOREIGN KEY (dept_code)
        REFERENCES departments(code)
        ON DELETE CASCADE
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS room_schedules (
      id INT AUTO_INCREMENT PRIMARY KEY,
      room_id INT NOT NULL,
      time_slot VARCHAR(20) NOT NULL,
      day_index TINYINT NOT NULL,
      label VARCHAR(160) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_room_slot_day (room_id, time_slot, day_index),
      CONSTRAINT fk_schedule_room FOREIGN KEY (room_id)
        REFERENCES rooms(id)
        ON DELETE CASCADE
    )
  `);
}

async function ensureSeedDepartmentsAndRooms() {
  const departments = [
    { code: "css", label: "Computer Studies (ICE / CCS)" },
    { code: "cba", label: "Business Administration (CBA)" },
    { code: "cas", label: "Arts and Sciences (CAS)" },
    { code: "cte", label: "Teacher Education" },
    { code: "ccje", label: "Criminal Justice Education (CCJE)" },
  ];

  for (const dept of departments) {
    await pool.query(
      `INSERT INTO departments (code, label)
       VALUES (?, ?)
       ON DUPLICATE KEY UPDATE label = VALUES(label)`,
      [dept.code, dept.label]
    );
  }

  const [roomRows] = await pool.query("SELECT COUNT(*) AS count FROM rooms");
  const roomCount = Number(roomRows[0]?.count || 0);
  if (roomCount > 0) return;

  const seedRooms = [
    { dept: "css", name: "ICE 101", section: "ICE", capacity: 40 },
    { dept: "css", name: "ICE 102", section: "ICE", capacity: 40 },
    { dept: "css", name: "ICE 104", section: "ICE", capacity: 40 },
    { dept: "css", name: "ICE 105", section: "ICE", capacity: 40 },
    { dept: "css", name: "ICE 106", section: "ICE", capacity: 40 },
    { dept: "css", name: "ICE 201", section: "ICE", capacity: 40 },
    { dept: "css", name: "ICE 202", section: "ICE", capacity: 40 },
    { dept: "css", name: "ICE 203", section: "ICE", capacity: 40 },
    { dept: "css", name: "ICE 204", section: "ICE", capacity: 40 },
    { dept: "css", name: "CCS LAB 1", section: "CCS", capacity: 35 },
    { dept: "cba", name: "CBA 201", section: "CBA", capacity: 40 },
    { dept: "cba", name: "CBA 202", section: "CBA", capacity: 40 },
    { dept: "cba", name: "CBA 301", section: "CBA", capacity: 40 },
    { dept: "cba", name: "CBA 302", section: "CBA", capacity: 40 },
    { dept: "cas", name: "CAS Office", section: "CAS", capacity: 20 },
    { dept: "cas", name: "Chemistry Laboratory", section: "CAS", capacity: 35 },
    { dept: "cas", name: "Social Laboratory", section: "CAS", capacity: 35 },
    { dept: "cas", name: "Studio Hall", section: "CAS", capacity: 35 },
    { dept: "cte", name: "ERC 102", section: "ERC", capacity: 40 },
    { dept: "cte", name: "ERC 103", section: "ERC", capacity: 40 },
    { dept: "cte", name: "ERC 201", section: "ERC", capacity: 40 },
    { dept: "cte", name: "ERC 202", section: "ERC", capacity: 40 },
    { dept: "cte", name: "ERC 301", section: "ERC", capacity: 40 },
    { dept: "cte", name: "ERC 302", section: "ERC", capacity: 40 },
    { dept: "cte", name: "ERC 303", section: "ERC", capacity: 40 },
    { dept: "ccje", name: "CCJE Office", section: "CCJE", capacity: 20 },
    { dept: "ccje", name: "Crime Scene Laboratory", section: "CCJE", capacity: 35 },
    { dept: "ccje", name: "Criminology Laboratory", section: "CCJE", capacity: 35 },
    { dept: "ccje", name: "Mock Court", section: "CCJE", capacity: 45 },
  ];

  for (const room of seedRooms) {
    await pool.query(
      `INSERT INTO rooms (dept_code, name, section, capacity)
       VALUES (?, ?, ?, ?)`,
      [room.dept, room.name, room.section, room.capacity]
    );
  }
}

function getCurrentSlot(date = new Date()) {
  const hours = date.getHours();
  if (hours === 12) return "12:00 PM";
  if (hours === 0) return "12:00 AM";
  if (hours > 12) return `${hours - 12}:00 PM`;
  return `${hours}:00 AM`;
}

function getCurrentDayIndex(date = new Date()) {
  const day = date.getDay();
  if (day === 0) return -1;
  return day - 1;
}

function normalizeScheduleValue(value) {
  const trimmed = normalizeText(value || "");
  if (!trimmed) return "Free";
  if (trimmed.toLowerCase() === "free") return "Free";
  return trimmed;
}

async function getUserByEmail(email) {
  const [rows] = await pool.query(
    "SELECT * FROM users WHERE email = ? LIMIT 1",
    [normalizeEmail(email)]
  );
  return rows[0] || null;
}

async function getUserById(id) {
  const [rows] = await pool.query(
    "SELECT * FROM users WHERE id = ? LIMIT 1",
    [id]
  );
  return rows[0] || null;
}

function mapUserForSession(user) {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
  };
}

function mapUserForProfile(user) {
  return {
    username: user.username || "",
    email: user.email || "",
    phone: user.phone || "",
    department: user.department || "CSS",
    role: user.role || "",
    language: user.language || "en-US",
    theme: user.theme || "light",
    emailNotifications: Boolean(user.email_notifications),
    pushNotifications: Boolean(user.push_notifications),
    profileImage: user.profile_image || "",
  };
}

async function loadSeedAdmins() {
  const seedPath = path.join(__dirname, "config", "users.json");

  try {
    const raw = await fs.promises.readFile(seedPath, "utf8");
    const users = JSON.parse(raw);
    return Array.isArray(users) ? users : [];
  } catch (error) {
    console.warn("Unable to read admin seed users:", error.message);
    return [];
  }
}

async function ensureSeedAdmins() {
  const seedUsers = await loadSeedAdmins();

  for (const seedUser of seedUsers) {
    const email = normalizeEmail(seedUser.email || "");
    const username = normalizeText(seedUser.username || "Admin");
    const password = String(seedUser.password || "");

    if (!email || !password) continue;

    seededAdminEmails.add(email);

    const [rows] = await pool.query(
      "SELECT id FROM users WHERE email = ? LIMIT 1",
      [email]
    );

    if (rows.length > 0) {
      await pool.query(
        `UPDATE users
         SET role = CASE
           WHEN role IS NULL OR TRIM(role) = '' THEN 'admin'
           ELSE role
         END
         WHERE email = ?`,
        [email]
      );
      continue;
    }

    const passwordHash = await bcrypt.hash(password, 12);
    await pool.query(
      `INSERT INTO users (
        username, email, password_hash, phone, department, role, language, theme,
        email_notifications, push_notifications
      ) VALUES (?, ?, ?, '', 'CSS', 'admin', 'en-US', 'light', 1, 1)`,
      [username, email, passwordHash]
    );
  }
}

app.get("/", (req, res) => {
  renderAuthPage(res, "index", req.query, {
    mode: "login",
    showAdminAccess: false,
  });
});

app.get("/public-schedule", async (req, res, next) => {
  try {
    let user = null;

    if (req.session.user) {
      user = await getUserById(req.session.user.id);
      if (!user) {
        req.session.destroy(() => {});
      } else {
        req.session.user = mapUserForSession(user);
      }
    }

    return res.render("dashboard", {
      username: user?.username || "",
      userEmail: user?.email || "",
      isAdmin: isAdminUser(user),
      isPublicView: true,
    });
  } catch (error) {
    return next(error);
  }
});

app.get("/login", requireGuest, (req, res) => {
  res.redirect(`/admin?${new URLSearchParams({
    ...(req.query.error ? { error: req.query.error } : {}),
    ...(req.query.success ? { success: req.query.success } : {}),
  }).toString()}`.replace(/\?$/, ""));
});

app.get("/admin", requireGuest, (req, res) => {
  renderAuthPage(res, "index", req.query, {
    mode: req.query.mode === "register" ? "register" : "login",
    showAdminAccess: true,
  });
});

app.post("/login", requireGuest, async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    const password = req.body.password || "";

    if (!email || !password) {
      return res.redirect("/?error=Email and password are required.");
    }

    const user = await getUserByEmail(email);
    if (!user) {
      return res.redirect("/?error=No account found for that email.");
    }

    const passwordMatches = await bcrypt.compare(password, user.password_hash);
    if (!passwordMatches) {
      return res.redirect("/?error=Incorrect password.");
    }

    if (!isAdminUser(user)) {
      return res.redirect("/admin?error=Admin access only.");
    }

    req.session.user = mapUserForSession(user);
    return saveSessionAndRedirect(req, res, "/admin/dashboard");
  } catch (error) {
    console.error("Login error:", error);
    return res.redirect("/admin?error=Unable to login right now.");
  }
});

app.get("/register", requireGuest, (req, res) => {
  res.redirect(`/admin?${new URLSearchParams({
    mode: "register",
    ...(req.query.error ? { error: req.query.error } : {}),
    ...(req.query.success ? { success: req.query.success } : {}),
  }).toString()}`);
});

app.post("/send-code", requireGuest, async (req, res) => {
  try {
    const username = normalizeText(req.body.username);
    const email = normalizeEmail(req.body.email);

    if (!username || !email) {
      return res.redirect("/admin?mode=register&error=Full name and email are required.");
    }

    const existingUser = await getUserByEmail(email);
    if (existingUser) {
      return res.redirect("/admin?mode=register&error=That email is already registered.");
    }

    const verificationCode = makeCode();
    const expiresAt = new Date(Date.now() + VERIFICATION_WINDOW_MINUTES * 60 * 1000);

    await pool.query(
      `INSERT INTO pending_registrations (username, email, verification_code, expires_at)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         username = VALUES(username),
         verification_code = VALUES(verification_code),
         expires_at = VALUES(expires_at)`,
      [username, email, verificationCode, expiresAt]
    );

    return res.redirect(
      `/verification?username=${encodeURIComponent(username)}&email=${encodeURIComponent(email)}&success=${encodeURIComponent(`Verification code: ${verificationCode}. It expires in ${VERIFICATION_WINDOW_MINUTES} minutes.`)}`
    );
  } catch (error) {
    console.error("Send code error:", error);
    return res.redirect("/admin?mode=register&error=Unable to start registration right now.");
  }
});

app.get("/verification", requireGuest, (req, res) => {
  const username = normalizeText(req.query.username || "");
  const email = normalizeEmail(req.query.email || "");

  renderAuthPage(res, "verIfication", req.query, {
    username,
    email,
  });
});

app.post("/resend-code", requireGuest, async (req, res) => {
  try {
    const username = normalizeText(req.body.username);
    const email = normalizeEmail(req.body.email);

    if (!username || !email) {
      return res.redirect("/admin?mode=register&error=Please start registration again.");
    }

    const verificationCode = makeCode();
    const expiresAt = new Date(Date.now() + VERIFICATION_WINDOW_MINUTES * 60 * 1000);

    await pool.query(
      `UPDATE pending_registrations
       SET username = ?, verification_code = ?, expires_at = ?
       WHERE email = ?`,
      [username, verificationCode, expiresAt, email]
    );

    return res.redirect(
      `/verification?username=${encodeURIComponent(username)}&email=${encodeURIComponent(email)}&success=${encodeURIComponent(`New verification code: ${verificationCode}. It expires in ${VERIFICATION_WINDOW_MINUTES} minutes.`)}`
    );
  } catch (error) {
    console.error("Resend code error:", error);
    return res.redirect("/admin?mode=register&error=Unable to resend the code right now.");
  }
});

app.post("/register", requireGuest, async (req, res) => {
  try {
    const username = normalizeText(req.body.username);
    const email = normalizeEmail(req.body.email);
    const code = normalizeText(req.body.code);
    const password = req.body.password || "";
    const confirmPassword = req.body.confirm_password || "";

    if (!username || !email || !code || !password || !confirmPassword) {
      return res.redirect(
        `/verification?username=${encodeURIComponent(username)}&email=${encodeURIComponent(email)}&error=${encodeURIComponent("All fields are required.")}`
      );
    }

    if (password !== confirmPassword) {
      return res.redirect(
        `/verification?username=${encodeURIComponent(username)}&email=${encodeURIComponent(email)}&error=${encodeURIComponent("Passwords do not match.")}`
      );
    }

    if (password.length < 6) {
      return res.redirect(
        `/verification?username=${encodeURIComponent(username)}&email=${encodeURIComponent(email)}&error=${encodeURIComponent("Password must be at least 6 characters long.")}`
      );
    }

    const [pendingRows] = await pool.query(
      "SELECT * FROM pending_registrations WHERE email = ? LIMIT 1",
      [email]
    );
    const pendingUser = pendingRows[0];

    if (!pendingUser) {
      return res.redirect("/admin?mode=register&error=Verification session expired. Please try again.");
    }

    if (String(pendingUser.verification_code) !== code) {
      return res.redirect(
        `/verification?username=${encodeURIComponent(username)}&email=${encodeURIComponent(email)}&error=${encodeURIComponent("Invalid verification code.")}`
      );
    }

    if (new Date(pendingUser.expires_at).getTime() < Date.now()) {
      await pool.query("DELETE FROM pending_registrations WHERE email = ?", [email]);
      return res.redirect("/admin?mode=register&error=Verification code expired. Please request a new one.");
    }

    const passwordHash = await bcrypt.hash(password, 12);

    const [result] = await pool.query(
      `INSERT INTO users (
        username, email, password_hash, phone, department, role, language, theme,
        email_notifications, push_notifications
      ) VALUES (?, ?, ?, '', 'CSS', '', 'en-US', 'light', 1, 1)`,
      [username, email, passwordHash]
    );

    await pool.query("DELETE FROM pending_registrations WHERE email = ?", [email]);

    const createdUser = await getUserById(result.insertId);
    await pool.query(
      "UPDATE users SET role = 'admin' WHERE id = ?",
      [createdUser.id]
    );
    createdUser.role = "admin";
    seededAdminEmails.add(createdUser.email);
    req.session.user = mapUserForSession(createdUser);

    return saveSessionAndRedirect(req, res, "/admin/dashboard");
  } catch (error) {
    console.error("Register error:", error);

    if (error && error.code === "ER_DUP_ENTRY") {
      return res.redirect("/admin?success=Account already exists. Please login.");
    }

    return res.redirect("/admin?mode=register&error=Unable to complete registration right now.");
  }
});

app.get("/admin/dashboard", requireAdmin, async (req, res, next) => {
  try {
    const user = await getUserById(req.session.user.id);
    if (!user) {
      req.session.destroy(() => {});
      return res.redirect("/admin?error=Your session is no longer valid.");
    }

    req.session.user = mapUserForSession(user);

    return res.render("dashboard", {
      username: user.username,
      userEmail: user.email,
      isAdmin: true,
      isPublicView: false,
    });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/departments", async (req, res, next) => {
  try {
    const [rows] = await pool.query("SELECT code, label FROM departments ORDER BY label");
    res.json({ departments: rows });
  } catch (error) {
    next(error);
  }
});

app.get("/api/departments/:code/rooms", async (req, res, next) => {
  try {
    const deptCode = normalizeText(req.params.code).toLowerCase();
    if (!deptCode) return res.status(400).json({ error: "Department code is required." });

    const nowSlot = getCurrentSlot();
    const dayIndex = getCurrentDayIndex();

    const [roomRows] = await pool.query(
      `SELECT r.id, r.dept_code AS deptCode, r.name, r.section, r.capacity, COUNT(s.id) AS scheduleCount
       FROM rooms r
       LEFT JOIN room_schedules s ON s.room_id = r.id
       WHERE r.dept_code = ?
       GROUP BY r.id
       ORDER BY r.name`,
      [deptCode]
    );

    let occupiedByRoomId = new Map();
    if (dayIndex >= 0 && TIME_SLOTS.includes(nowSlot)) {
      const [occupiedRows] = await pool.query(
        `SELECT s.room_id AS roomId, s.label
         FROM room_schedules s
         INNER JOIN rooms r ON r.id = s.room_id
         WHERE r.dept_code = ? AND s.time_slot = ? AND s.day_index = ?`,
        [deptCode, nowSlot, dayIndex]
      );
      occupiedByRoomId = new Map(
        occupiedRows
          .map((row) => [Number(row.roomId), normalizeScheduleValue(row.label)])
          .filter(([, value]) => value !== "Free")
      );
    }

    const rooms = roomRows.map((room) => {
      const roomId = Number(room.id);
      const occupiedNow = occupiedByRoomId.has(roomId);
      return {
        id: roomId,
        deptCode: room.deptCode,
        name: room.name,
        section: room.section,
        capacity: Number(room.capacity),
        scheduleCount: Number(room.scheduleCount || 0),
        status: occupiedNow ? "occupied" : "available",
      };
    });

    res.json({ rooms, nowSlot, dayIndex });
  } catch (error) {
    next(error);
  }
});

app.get("/api/rooms/:id/schedule", async (req, res, next) => {
  try {
    const roomId = Number(req.params.id);
    if (!Number.isFinite(roomId) || roomId <= 0) {
      return res.status(400).json({ error: "Invalid room id." });
    }

    const [roomRows] = await pool.query(
      "SELECT id, dept_code AS deptCode, name, section, capacity FROM rooms WHERE id = ? LIMIT 1",
      [roomId]
    );
    const room = roomRows[0];
    if (!room) return res.status(404).json({ error: "Room not found." });

    const schedule = Object.fromEntries(TIME_SLOTS.map((slot) => [slot, Array(DAYS.length).fill("Free")]));
    const [rows] = await pool.query(
      "SELECT time_slot AS timeSlot, day_index AS dayIndex, label FROM room_schedules WHERE room_id = ?",
      [roomId]
    );

    for (const row of rows) {
      const slot = row.timeSlot;
      const idx = Number(row.dayIndex);
      if (!schedule[slot]) continue;
      if (idx < 0 || idx >= DAYS.length) continue;
      schedule[slot][idx] = normalizeScheduleValue(row.label);
    }

    res.json({
      room: {
        id: Number(room.id),
        deptCode: room.deptCode,
        name: room.name,
        section: room.section,
        capacity: Number(room.capacity),
      },
      schedule,
      timeSlots: TIME_SLOTS,
      days: DAYS,
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/rooms", requireAdmin, async (req, res, next) => {
  try {
    const deptCode = normalizeText(req.body.deptCode).toLowerCase();
    const name = normalizeText(req.body.name);
    const section = normalizeText(req.body.section) || "N/A";
    const capacity = Number(req.body.capacity || 40);

    if (!deptCode || !name) {
      return res.status(400).json({ error: "Department and room name are required." });
    }
    if (!Number.isFinite(capacity) || capacity <= 0) {
      return res.status(400).json({ error: "Capacity must be a positive number." });
    }

    await pool.query(
      "INSERT INTO rooms (dept_code, name, section, capacity) VALUES (?, ?, ?, ?)",
      [deptCode, name, section, capacity]
    );

    const [rows] = await pool.query(
      "SELECT id, dept_code AS deptCode, name, section, capacity FROM rooms WHERE dept_code = ? AND name = ? LIMIT 1",
      [deptCode, name]
    );

    res.status(201).json({ room: rows[0] });
  } catch (error) {
    if (error && error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "That room already exists in this department." });
    }
    next(error);
  }
});

app.patch("/api/rooms/:id", requireAdmin, async (req, res, next) => {
  try {
    const roomId = Number(req.params.id);
    if (!Number.isFinite(roomId) || roomId <= 0) {
      return res.status(400).json({ error: "Invalid room id." });
    }

    const deptCode = req.body.deptCode ? normalizeText(req.body.deptCode).toLowerCase() : null;
    const name = req.body.name ? normalizeText(req.body.name) : null;
    const section = req.body.section ? normalizeText(req.body.section) : null;
    const capacity = req.body.capacity !== undefined ? Number(req.body.capacity) : null;

    const updates = [];
    const params = [];

    if (deptCode) {
      updates.push("dept_code = ?");
      params.push(deptCode);
    }
    if (name) {
      updates.push("name = ?");
      params.push(name);
    }
    if (section) {
      updates.push("section = ?");
      params.push(section);
    }
    if (capacity !== null) {
      if (!Number.isFinite(capacity) || capacity <= 0) {
        return res.status(400).json({ error: "Capacity must be a positive number." });
      }
      updates.push("capacity = ?");
      params.push(capacity);
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: "No updates provided." });
    }

    params.push(roomId);

    await pool.query(`UPDATE rooms SET ${updates.join(", ")} WHERE id = ?`, params);

    const [rows] = await pool.query(
      "SELECT id, dept_code AS deptCode, name, section, capacity FROM rooms WHERE id = ? LIMIT 1",
      [roomId]
    );
    if (!rows[0]) return res.status(404).json({ error: "Room not found." });
    res.json({ room: rows[0] });
  } catch (error) {
    if (error && error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "That room already exists in this department." });
    }
    next(error);
  }
});

app.delete("/api/rooms/:id", requireAdmin, async (req, res, next) => {
  try {
    const roomId = Number(req.params.id);
    if (!Number.isFinite(roomId) || roomId <= 0) {
      return res.status(400).json({ error: "Invalid room id." });
    }

    const [result] = await pool.query("DELETE FROM rooms WHERE id = ? LIMIT 1", [roomId]);
    if (result.affectedRows === 0) return res.status(404).json({ error: "Room not found." });

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.put("/api/rooms/:id/schedule", requireAdmin, async (req, res, next) => {
  try {
    const roomId = Number(req.params.id);
    if (!Number.isFinite(roomId) || roomId <= 0) {
      return res.status(400).json({ error: "Invalid room id." });
    }

    const schedule = req.body?.schedule;
    if (!schedule || typeof schedule !== "object") {
      return res.status(400).json({ error: "Schedule payload is required." });
    }

    const [roomRows] = await pool.query("SELECT id FROM rooms WHERE id = ? LIMIT 1", [roomId]);
    if (!roomRows[0]) return res.status(404).json({ error: "Room not found." });

    await pool.query("DELETE FROM room_schedules WHERE room_id = ?", [roomId]);

    const inserts = [];
    for (const slot of TIME_SLOTS) {
      const row = Array.isArray(schedule[slot]) ? schedule[slot] : Array(DAYS.length).fill("Free");
      for (let dayIdx = 0; dayIdx < DAYS.length; dayIdx++) {
        const value = normalizeScheduleValue(row[dayIdx]);
        if (value === "Free") continue;
        inserts.push([roomId, slot, dayIdx, value]);
      }
    }

    if (inserts.length > 0) {
      await pool.query(
        "INSERT INTO room_schedules (room_id, time_slot, day_index, label) VALUES ?",
        [inserts]
      );
    }

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.get("/dashboard", (req, res) => {
  res.redirect("/admin/dashboard");
});

app.get("/admin/profile", requireAdmin, async (req, res, next) => {
  try {
    const user = await getUserById(req.session.user.id);
    if (!user) {
      req.session.destroy(() => {});
      return res.redirect("/admin?error=Your session is no longer valid.");
    }

    return res.render("profile", {
      ...mapUserForProfile(user),
      success: req.query.success || "",
      error: req.query.error || "",
    });
  } catch (error) {
    return next(error);
  }
});

app.get("/profile", (req, res) => {
  res.redirect("/admin/profile");
});

app.post("/admin/profile", requireAdmin, async (req, res) => {
  try {
    const fullName = normalizeText(req.body.fullName);
    const email = normalizeEmail(req.body.email);
    const phone = normalizeText(req.body.phone);
    const department = normalizeText(req.body.department) || "CSS";
    const role = normalizeText(req.body.role);
    const language = normalizeText(req.body.language) || "en-US";
    const theme = normalizeText(req.body.theme) || "light";
    const emailNotifications = req.body.emailNotifications ? 1 : 0;
    const pushNotifications = req.body.pushNotifications ? 1 : 0;
    const profileImage = normalizeText(req.body.profileImage || "");

    if (!fullName || !email || !department) {
      return res.redirect("/admin/profile?error=Full name, email, and department are required.");
    }

    const [emailRows] = await pool.query(
      "SELECT id FROM users WHERE email = ? AND id <> ? LIMIT 1",
      [email, req.session.user.id]
    );
    if (emailRows.length > 0) {
      return res.redirect("/admin/profile?error=That email address is already in use.");
    }

    await pool.query(
      `UPDATE users
       SET username = ?, email = ?, phone = ?, department = ?, role = ?,
           language = ?, theme = ?, email_notifications = ?, push_notifications = ?,
           profile_image = ?
       WHERE id = ?`,
      [
        fullName,
        email,
        phone,
        department,
        role,
        language,
        theme,
        emailNotifications,
        pushNotifications,
        profileImage || null,
        req.session.user.id,
      ]
    );

    req.session.user.username = fullName;
    req.session.user.email = email;

    return res.redirect("/admin/profile?success=Profile updated successfully.");
  } catch (error) {
    console.error("Profile update error:", error);
    return res.redirect("/admin/profile?error=Unable to save your profile right now.");
  }
});

app.post("/profile", (req, res) => {
  res.redirect(307, "/admin/profile");
});

["dashboard"].forEach((route) => {
  app.get(`/${route}.html`, (req, res) => res.redirect("/admin/dashboard"));
});

app.get("/logout", (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("connect.sid");
    res.redirect("/admin?success=You have been logged out.");
  });
});

app.get("/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({
      status: "ok",
      mode: "mysql",
      database: DB_NAME,
      message: "Application and MySQL connection are healthy.",
    });
  } catch (error) {
    res.status(500).json({
      status: "error",
      mode: "mysql",
      database: DB_NAME,
      message: "Database connection failed.",
      detail: error.message,
    });
  }
});

app.use((req, res) => {
  res.status(404).render("404", { message: "Page not found", currentPath: req.path });
});

app.use((error, req, res, next) => {
  console.error("Unhandled error:", error);
  res.status(500).render("error", {
    message: "Something went wrong while processing your request.",
    error,
  });
});

async function startServer() {
  try {
    await initializeDatabase();
    await ensureSeedAdmins();
    await ensureSeedDepartmentsAndRooms();
    app.listen(PORT, () => {
      console.log(`Server running on http://localhost:${PORT}`);
      console.log(`Connected to MySQL database "${DB_NAME}" on ${DB_HOST}:${DB_PORT}`);
    });
  } catch (error) {
    console.error("Failed to start application:", error.message);
    process.exit(1);
  }
}

startServer();
