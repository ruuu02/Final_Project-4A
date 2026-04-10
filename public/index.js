const loginForm = document.getElementById("loginForm");
const registerForm = document.getElementById("registerForm");
const showRegister = document.getElementById("showRegister");
const showLogin = document.getElementById("showLogin");
let usageData = [];
let currentUsage = 84;

function switchToRegister(pushUrl = true) {
  if (loginForm) loginForm.style.display = "none";
  if (registerForm) registerForm.style.display = "flex";
  if (pushUrl) {
    window.history.replaceState({}, "", "/admin?mode=register");
  }
}

function switchToLogin(pushUrl = true) {
  if (registerForm) registerForm.style.display = "none";
  if (loginForm) loginForm.style.display = "flex";
  if (pushUrl) {
    window.history.replaceState({}, "", "/admin");
  }
}

showRegister?.addEventListener("click", (e) => {
  e.preventDefault();
  switchToRegister();
});

showLogin?.addEventListener("click", (e) => {
  e.preventDefault();
  switchToLogin();
});

document.querySelectorAll('a[href^="#"]').forEach((anchor) => {
  anchor.addEventListener("click", function (e) {
    const href = this.getAttribute("href");
    if (href === "#") {
      return;
    }
    e.preventDefault();
    const target = document.querySelector(href);
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });
});

function generateUsageData() {
  const variation = (Math.random() - 0.5) * 4;
  currentUsage += variation;
  currentUsage = Math.max(65, Math.min(98, currentUsage));

  usageData.push(currentUsage);
  if (usageData.length > 20) {
    usageData.shift();
  }

  const availableRoomsDisplay = document.getElementById("available-rooms-display");
  if (availableRoomsDisplay) {
    const availableRooms = Math.floor(Math.random() * 5) + 5;
    availableRoomsDisplay.textContent = String(availableRooms);
  }

  const utilizationDisplay = document.getElementById("utilization-score");
  if (utilizationDisplay) {
    utilizationDisplay.textContent = `${Math.round(currentUsage)}%`;
  }

  drawUsageChart();
}

function drawUsageChart() {
  const canvas = document.getElementById("usageChart");
  if (!canvas || usageData.length < 2) return;

  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const padding = 30;
  const chartWidth = canvas.width - padding * 2;
  const chartHeight = canvas.height - padding * 2;
  const minValue = Math.min(...usageData) - 2;
  const maxValue = Math.max(...usageData) + 2;
  const range = maxValue - minValue || 1;

  ctx.strokeStyle = "rgba(255,255,255,0.15)";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = padding + (chartHeight / 4) * i;
    ctx.beginPath();
    ctx.moveTo(padding, y);
    ctx.lineTo(canvas.width - padding, y);
    ctx.stroke();
  }

  ctx.strokeStyle = "#ef4469";
  ctx.lineWidth = 3;
  ctx.beginPath();
  usageData.forEach((value, i) => {
    const x = padding + (chartWidth / (usageData.length - 1)) * i;
    const y = padding + chartHeight - ((value - minValue) / range) * chartHeight;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

document.addEventListener("DOMContentLoaded", () => {
  if (registerForm && registerForm.style.display !== "none") {
    switchToRegister(false);
  } else {
    switchToLogin(false);
  }

  generateUsageData();
  setInterval(generateUsageData, 3000);
});
