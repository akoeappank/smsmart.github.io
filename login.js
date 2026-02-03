async function login() {
  const u = document.getElementById("username").value.trim();
  const p = document.getElementById("password").value.trim();

  if (!u || !p) {
    alert("Username dan password wajib diisi");
    return;
  }

  try {
    const res = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include", // 🔴 WAJIB UNTUK SESSION
      body: JSON.stringify({ username: u, password: p })
    });

    if (!res.ok) {
      alert("Username atau password salah");
      return;
    }

    const user = await res.json();

    // ❌ TIDAK ADA localStorage
    // SESSION SUDAH DI SERVER

    if (user.role === "admin") {
      location.href = "/admin/dashboard.html";
    } else if (user.role === "kasir") {
      location.href = "/kasir/kasir.html";
    } else {
      alert("Role tidak dikenali");
    }

  } catch (err) {
    alert("Gagal terhubung ke server");
  }
}
