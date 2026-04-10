document.addEventListener("DOMContentLoaded", () => {
  const imageUpload = document.getElementById("imageUpload");
  const themeRadios = document.querySelectorAll('input[name="theme"]');

  if (imageUpload) {
    imageUpload.addEventListener("change", handleImageUpload);
  }

  themeRadios.forEach((radio) => {
    radio.addEventListener("change", () => {
      document.body.classList.toggle("dark-mode", radio.value === "dark" && radio.checked);
    });
  });
});

function uploadImage() {
  const imageUpload = document.getElementById("imageUpload");
  if (imageUpload) {
    imageUpload.click();
  }
}

function handleImageUpload(event) {
  const file = event.target.files[0];
  if (!file) {
    return;
  }

  if (!file.type.startsWith("image/")) {
    showToast("Please select a valid image file", "error");
    return;
  }

  if (file.size > 5 * 1024 * 1024) {
    showToast("Image size should be less than 5MB", "error");
    return;
  }

  const reader = new FileReader();
  reader.onload = (loadEvent) => {
    const imageValue = loadEvent.target.result;
    const profileImage = document.getElementById("profileImage");
    const profileImageInput = document.getElementById("profileImageInput");

    if (profileImage) {
      profileImage.src = imageValue;
    }

    if (profileImageInput) {
      profileImageInput.value = imageValue;
    }

    showToast("Profile picture ready to save.");
  };

  reader.onerror = () => {
    showToast("Error reading image file", "error");
  };

  reader.readAsDataURL(file);
}

function saveProfile() {
  const form = document.getElementById("profileForm");
  if (!form) {
    return;
  }

  const fullName = form.querySelector('input[name="fullName"]')?.value.trim();
  const email = form.querySelector('input[name="email"]')?.value.trim();
  const department = form.querySelector('select[name="department"]')?.value.trim();

  if (!fullName || !email || !department) {
    showToast("Please fill in all required fields", "error");
    return;
  }

  form.submit();
}

function cancelChanges() {
  window.location.href = "/admin/dashboard";
}

function showToast(message, type = "success") {
  const toast = document.getElementById("successToast");
  if (!toast) {
    return;
  }

  const icon = toast.querySelector(".material-icons");
  const messageEl = toast.querySelector(".toast-message");
  if (messageEl) {
    messageEl.textContent = message;
  }

  if (icon) {
    icon.textContent = type === "error" ? "error" : "check_circle";
  }

  toast.style.background = type === "error" ? "#e74c3c" : "#27ae60";
  toast.classList.add("show");

  setTimeout(() => {
    toast.classList.remove("show");
  }, 2500);
}
