const http = require("http");
const fs = require("fs");
const path = require("path");
const url = require("url");

const PORT = 3000;
const ROOT = path.join(__dirname, "..");
const DATA = path.join(__dirname, "data");

// ===== HOLD CONFIG =====
const HOLD_EXPIRE_MS = 30 * 60 * 1000; // 30 menit
let lastTransactionTime = 0;

// ===== SESSION =====
const sessions = {}; // { sessionId: { username, role, createdAt } }

function generateSessionId() {
  return Math.random().toString(36).slice(2) + Date.now();
}

function parseCookies(req) {
  const list = {};
  const rc = req.headers.cookie;
  if (!rc) return list;
  rc.split(";").forEach(cookie => {
    const parts = cookie.split("=");
    list[parts.shift().trim()] = decodeURIComponent(parts.join("="));
  });
  return list;
}

function cleanupSessions() {
  const now = Date.now();
  const expired = 24 * 60 * 60 * 1000; // 24 jam
  
  for (const sessionId in sessions) {
    if (now - sessions[sessionId].createdAt > expired) {
      delete sessions[sessionId];
    }
  }
}

// Jalankan cleanup setiap jam
setInterval(cleanupSessions, 60 * 60 * 1000);

if (!fs.existsSync(DATA)) fs.mkdirSync(DATA, { recursive: true });

// ===== HELPERS =====
function send(res, code, data, type = "application/json") {
  res.writeHead(code, { "Content-Type": type });
  res.end(type === "application/json" ? JSON.stringify(data) : data);
}

function readJSON(file, def) {
  const p = path.join(DATA, file);
  if (!fs.existsSync(p)) {
    const dir = path.dirname(p);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(p, JSON.stringify(def, null, 2));
  }
  try { 
    return JSON.parse(fs.readFileSync(p, "utf8")); 
  } catch (e) { 
    console.error(`Error reading ${file}:`, e.message);
    fs.writeFileSync(p, JSON.stringify(def, null, 2)); 
    return def; 
  }
}

function writeJSON(file, data) {
  const p = path.join(DATA, file);
  const dir = path.dirname(p);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(p, JSON.stringify(data, null, 2));
}

function body(req) {
  return new Promise(resolve => {
    let d=""; 
    req.on("data",c=>d+=c);
    req.on("end",()=>{ 
      try {
        resolve(JSON.parse(d||"{}"))
      } catch(e) {
        console.error("Error parsing body:", e.message);
        resolve({})
      }
    });
  });
}

// ===== STATIC =====
function serveStatic(req, res, p) {
  if (p === "/" || p === "/login") p = "/login.html";
  const file = path.join(ROOT, p);
  
  // Security check
  if (!file.startsWith(ROOT)) {
    return send(res, 403, "Forbidden", "text/plain");
  }
  
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    return false;
  }

  const ext = path.extname(file);
  const mime = {
    ".html":"text/html",
    ".css":"text/css",
    ".js":"application/javascript",
    ".json":"application/json",
    ".png":"image/png",
    ".jpg":"image/jpeg",
    ".jpeg":"image/jpeg",
    ".svg":"image/svg+xml",
    ".ico":"image/x-icon"
  };

  // Refresh produk page jika ada transaksi baru
  if (p.includes("/admin/produk.html") && Date.now() - lastTransactionTime < 5000) {
    res.setHeader("Refresh", "2");
  }

  send(res, 200, fs.readFileSync(file), mime[ext] || "text/plain");
  return true;
}

// ===== AUTH MIDDLEWARE =====
function checkAuth(req, allowedRoles = []) {
  const cookies = parseCookies(req);
  const session = sessions[cookies.sessionId];
  
  if (!session) {
    return { authorized: false, error: "Belum login" };
  }
  
  if (allowedRoles.length > 0 && !allowedRoles.includes(session.role)) {
    return { 
      authorized: false, 
      error: "Akses ditolak. Role tidak diizinkan" 
    };
  }
  
  return { authorized: true, user: session };
}

// ===== UTILITY FUNCTIONS FOR DATE =====
function parseIDDate(str) {
  try {
    if (!str) return null;
    const [d, m, y] = str.split("/");
    if (!d || !m || !y) return null;
    return new Date(y, m - 1, d);
  } catch (e) {
    console.error("Error parsing date:", str, e.message);
    return null;
  }
}

function formatIDDate(date) {
  try {
    const d = String(date.getDate()).padStart(2, '0');
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const y = date.getFullYear();
    return `${d}/${m}/${y}`;
  } catch (e) {
    console.error("Error formatting date:", e.message);
    return null;
  }
}

function getDaysAgo(days) {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date;
}

// ===== HELPER FUNCTION UNTUK PROSES DATA HARIAN =====
function processHarianData(transaksi, produk) {
  // Group by tanggal
  const dailyMap = {};
  
  transaksi.forEach(t => {
    if (!t.tanggal) return;
    
    if (!dailyMap[t.tanggal]) {
      dailyMap[t.tanggal] = {
        tanggal: t.tanggal,
        transaksi: 0,
        pendapatan: 0,
        keuntungan: 0,
        tunai: 0,
        non_tunai: 0,
        metode_pembayaran: {}
      };
    }
    
    dailyMap[t.tanggal].transaksi += 1;
    dailyMap[t.tanggal].pendapatan += (t.total || 0);
    
    // Hitung per jenis pembayaran
    if (t.jenis === "TUNAI") {
      dailyMap[t.tanggal].tunai += (t.total || 0);
    } else {
      dailyMap[t.tanggal].non_tunai += (t.total || 0);
      
      // Klasifikasi metode pembayaran non-tunai
      const extra = t.extra || {};
      const bank = String(extra.bank || "").toUpperCase().trim();
      const metode = String(extra.metode || "").toUpperCase().trim();
      const ref = String(extra.ref || "").toUpperCase().trim();
      
      let metodeKey = "Lainnya";
      if (bank === "BCA" || metode === "BCA" || ref.includes("BCA")) {
        metodeKey = "BCA";
      } 
      else if (bank === "MANDIRI" || metode === "MANDIRI" || ref.includes("MANDIRI")) {
        metodeKey = "MANDIRI";
      }
      else if (bank === "BRI" || metode === "BRI" || ref.includes("BRI")) {
        metodeKey = "BRI";
      }
      else if (bank === "BNI" || metode === "BNI" || ref.includes("BNI")) {
        metodeKey = "BNI";
      }
      else if (metode === "QRIS" || metode.includes("QR") || bank === "QRIS") {
        metodeKey = "QRIS";
      }
      else if (metode === "EDC" || metode.includes("EDC") || bank === "EDC") {
        metodeKey = "EDC";
      }
      else if (metode === "TRANSFER" || metode.includes("TRANSFER") || bank === "TRANSFER") {
        metodeKey = "Transfer";
      }
      
      dailyMap[t.tanggal].metode_pembayaran[metodeKey] = 
        (dailyMap[t.tanggal].metode_pembayaran[metodeKey] || 0) + (t.total || 0);
    }
    
    // Hitung keuntungan
    (t.items || []).forEach(i => {
      const p = produk.find(x => String(x.barcode) === String(i.barcode));
      if (p) {
        const hargaJual = Number(i.harga || p.harga_pcs || 0);
        const hargaBeli = Number(p.harga_beli || 0);
        const keuntunganPerItem = (hargaJual - hargaBeli) * Number(i.qty || 0);
        dailyMap[t.tanggal].keuntungan += keuntunganPerItem;
      }
    });
  });
  
  const dailyData = Object.values(dailyMap);
  
  // Urutkan dari terlama ke terbaru
  dailyData.sort((a, b) => {
    if (!a.tanggal || !b.tanggal) return 0;
    
    try {
      const [d1, m1, y1] = a.tanggal.split('/');
      const [d2, m2, y2] = b.tanggal.split('/');
      
      if (!d1 || !m1 || !y1 || !d2 || !m2 || !y2) return 0;
      
      const date1 = new Date(y1, m1-1, d1);
      const date2 = new Date(y2, m2-1, d2);
      
      if (isNaN(date1.getTime()) || isNaN(date2.getTime())) return 0;
      
      return date1 - date2; // Urutkan dari terlama ke terbaru
    } catch (error) {
      return 0;
    }
  });
  
  return dailyData;
}

// ===== API =====
async function api(req, res, p) {
  console.log(`${new Date().toISOString()} ${req.method} ${p}`);
  
  // =========================
  // PUBLIC ENDPOINTS (NO AUTH)
  // =========================
  if (p === "/api/login" && req.method === "POST") {
    const { username, password } = await body(req);

    const defaultUsers = [
      { username: "admin", password: "admin123", role: "admin" },
      { username: "kasir", password: "kasir123", role: "kasir" },
      { username: "owner", password: "owner123", role: "admin" }
    ];

    let user = defaultUsers.find(
      x => x.username === username && x.password === password
    );

    if (!user) {
      const users = readJSON("users.json", []);
      user = users.find(x => x.username === username && x.password === password);
    }

    if (!user) {
      return send(res, 401, { error: "Username atau password salah" });
    }

    // Buat session
    const sessionId = generateSessionId();
    sessions[sessionId] = {
      username: user.username,
      role: user.role,
      createdAt: Date.now()
    };

    res.setHeader(
      "Set-Cookie",
      `sessionId=${sessionId}; HttpOnly; Path=/; Max-Age=${24 * 60 * 60}` // 24 jam
    );

    return send(res, 200, { 
      username: user.username, 
      role: user.role,
      message: "Login berhasil"
    });
  }

  if (p === "/api/health" && req.method === "GET") {
    return send(res, 200, { 
      status: "OK", 
      timestamp: new Date().toISOString(),
      sessionCount: Object.keys(sessions).length
    });
  }

  // =========================
  // PROTECTED ENDPOINTS (REQUIRE AUTH)
  // =========================
  
  // CEK SESSION
  if (p === "/api/me" && req.method === "GET") {
    const auth = checkAuth(req);
    if (!auth.authorized) {
      return send(res, 401, { error: auth.error });
    }
    return send(res, 200, {
      username: auth.user.username,
      role: auth.user.role
    });
  }

  // LOGOUT
  if (p === "/api/logout" && req.method === "POST") {
    const cookies = parseCookies(req);
    if (cookies.sessionId && sessions[cookies.sessionId]) {
      delete sessions[cookies.sessionId];
    }
    res.setHeader(
      "Set-Cookie",
      "sessionId=; HttpOnly; Path=/; Max-Age=0"
    );
    return send(res, 200, { success: true, message: "Logout berhasil" });
  }

  // =========================
  // SUPPLIER MANAGEMENT
  // =========================
  if (p === "/api/supplier/list" && req.method === "GET") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const suppliers = readJSON("supplier.json", []);
    return send(res, 200, suppliers);
  }

  if (p === "/api/supplier/add" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const data = await body(req);
    const suppliers = readJSON("supplier.json", []);
    
    // Jika ada ID (edit), update data
    if (data.id) {
      const index = suppliers.findIndex(s => s.id == data.id);
      if (index !== -1) {
        suppliers[index] = {
          ...suppliers[index],
          ...data,
          updated_at: new Date().toISOString(),
          updated_by: auth.user.username
        };
      }
    } else {
      // Jika tidak ada ID (tambah baru)
      const newSupplier = {
        id: Date.now(),
        nama: data.nama,
        alamat: data.alamat,
        telp: data.telp,
        sales: data.sales || "",
        jenis: data.jenis || "",
        created_at: new Date().toISOString(),
        created_by: auth.user.username,
        updated_at: new Date().toISOString()
      };
      suppliers.push(newSupplier);
    }
    
    writeJSON("supplier.json", suppliers);
    return send(res, 200, { 
      success: true, 
      message: data.id ? "Supplier berhasil diperbarui" : "Supplier berhasil ditambahkan" 
    });
  }

  if (p === "/api/supplier/delete" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const { id } = await body(req);
    const suppliers = readJSON("supplier.json", []);
    const filtered = suppliers.filter(s => s.id != id);
    
    writeJSON("supplier.json", filtered);
    return send(res, 200, { 
      success: true, 
      message: "Supplier berhasil dihapus" 
    });
  }

  if (p === "/api/supplier/import" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const data = await body(req);
    const suppliers = readJSON("supplier.json", []);
    
    if (!Array.isArray(data)) {
      return send(res, 400, { error: "Data harus berupa array" });
    }
    
    let imported = 0;
    let updated = 0;
    
    data.forEach(item => {
      // Validasi data minimal
      if (!item.nama || !item.alamat || !item.telp) {
        console.warn("Data supplier tidak lengkap, dilewati:", item);
        return;
      }
      
      // Cek apakah supplier sudah ada berdasarkan nama dan telp
      const existingIndex = suppliers.findIndex(s => 
        s.nama.toLowerCase() === item.nama.toLowerCase() && 
        s.telp === item.telp
      );
      
      if (existingIndex !== -1) {
        // Update existing
        suppliers[existingIndex] = {
          ...suppliers[existingIndex],
          ...item,
          updated_at: new Date().toISOString(),
          updated_by: auth.user.username
        };
        updated++;
      } else {
        // Tambah baru
        suppliers.push({
          id: Date.now() + Math.floor(Math.random() * 1000),
          nama: item.nama,
          alamat: item.alamat,
          telp: item.telp,
          sales: item.sales || "",
          jenis: item.jenis || "",
          created_at: new Date().toISOString(),
          created_by: auth.user.username,
          updated_at: new Date().toISOString()
        });
        imported++;
      }
    });
    
    writeJSON("supplier.json", suppliers);
    
    return send(res, 200, { 
      success: true, 
      message: `Import berhasil: ${imported} data baru, ${updated} data diperbarui`,
      imported: imported,
      updated: updated,
      total: suppliers.length
    });
  }

  // =========================
  // USER MANAGEMENT (ADMIN ONLY)
  // =========================
  if (p === "/api/users/list" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    return send(res, 200, readJSON("users.json", []));
  }

  if (p === "/api/users/add" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const data = await body(req);
    const users = readJSON("users.json", []);
    
    if (users.find(u => u.username === data.username)) {
      return send(res, 409, { error: "Username sudah digunakan" });
    }
    
    users.push({
      username: data.username,
      password: data.password,
      role: data.role || "kasir",
      created_at: new Date().toISOString(),
      created_by: auth.user.username
    });
    
    writeJSON("users.json", users);
    return send(res, 200, { success: true, message: "User berhasil ditambahkan" });
  }

  if (p === "/api/users/delete" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const { username } = await body(req);
    const users = readJSON("users.json", []);
    
    // Jangan hapus user sendiri atau admin utama
    if (username === auth.user.username) {
      return send(res, 400, { error: "Tidak dapat menghapus akun sendiri" });
    }
    
    if (username === "admin") {
      return send(res, 400, { error: "Tidak dapat menghapus admin utama" });
    }
    
    const filtered = users.filter(u => u.username !== username);
    writeJSON("users.json", filtered);
    
    return send(res, 200, { 
      success: true, 
      message: `User ${username} berhasil dihapus` 
    });
  }

  // =========================
  // KATEGORI
  // =========================
  if (p === "/api/kategori" && req.method === "GET") {
    return send(res, 200, readJSON("kategori.json", []));
  }
  
  if (p === "/api/kategori" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const { nama } = await body(req);
    const kategori = readJSON("kategori.json", []);
    
    if (nama && !kategori.includes(nama)) {
      kategori.push(nama);
      writeJSON("kategori.json", kategori);
    }
    
    return send(res, 200, kategori);
  }

  // =========================
  // PRODUK
  // =========================
  if (p === "/api/produk" && req.method === "GET") {
    const auth = checkAuth(req);
    if (!auth.authorized) {
      return send(res, 401, { error: auth.error });
    }
    return send(res, 200, readJSON("produk.json", []));
  }
  
  if (p === "/api/produk" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const data = await body(req);
    const produk = readJSON("produk.json", []);
    
    // Cek duplikasi barcode
    if (produk.find(p => p.barcode === data.barcode)) {
      return send(res, 409, { error: "Barcode sudah terdaftar" });
    }
    
    produk.push({
      ...data,
      id: Date.now(),
      created_at: new Date().toISOString(),
      created_by: auth.user.username
    });
    
    writeJSON("produk.json", produk);
    return send(res, 200, { 
      success: true, 
      message: "Produk berhasil ditambahkan" 
    });
  }
  
  if (p === "/api/produk" && req.method === "PUT") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const data = await body(req);
    const produk = readJSON("produk.json", []);
    const index = produk.findIndex(x => x.barcode === data.barcode);
    
    if (index === -1) {
      return send(res, 404, { error: "Produk tidak ditemukan" });
    }
    
    produk[index] = {
      ...produk[index],
      ...data,
      updated_at: new Date().toISOString(),
      updated_by: auth.user.username
    };
    
    writeJSON("produk.json", produk);
    return send(res, 200, { 
      success: true, 
      message: "Produk berhasil diperbarui" 
    });
  }
  
  if (p === "/api/produk" && req.method === "DELETE") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const query = url.parse(req.url, true).query;
    const produk = readJSON("produk.json", []);
    const filtered = produk.filter(x => x.barcode !== query.barcode);
    
    writeJSON("produk.json", filtered);
    return send(res, 200, { 
      success: true, 
      message: "Produk berhasil dihapus" 
    });
  }

  // =========================
  // KASIR - CARI PRODUK
  // =========================
  if ((p === "/api/produk/by-barcode" || p === "/api/produk/cari") && req.method === "POST") {
    const auth = checkAuth(req, ["kasir", "admin"]);
    if (!auth.authorized) {
      return send(res, 401, { error: auth.error });
    }
    
    const data = await body(req);
    const produk = readJSON("produk.json", []);
    const found = produk.find(x => String(x.barcode) === String(data.barcode || data.q));
    
    if (!found) {
      return send(res, 404, { 
        error: "Produk tidak ditemukan",
        barcode: data.barcode
      });
    }
    
    // Cek stok
    if ((found.stok || 0) <= 0) {
      return send(res, 400, { 
        error: "Stok habis",
        produk: found
      });
    }
    
    return send(res, 200, found);
  }

  // =========================
  // HOLD TRANSAKSI
  // =========================
  if (p === "/api/hold/list" && req.method === "GET") {
    const auth = checkAuth(req, ["kasir", "admin"]);
    if (!auth.authorized) {
      return send(res, 401, { error: auth.error });
    }
    
    const holds = readJSON("hold.json", []);
    const now = Date.now();
    const alive = holds.filter(h => now - h.createdAt < HOLD_EXPIRE_MS);
    
    if (alive.length !== holds.length) {
      writeJSON("hold.json", alive);
    }
    
    return send(res, 200, alive);
  }

  if (p === "/api/hold/add" && req.method === "POST") {
    const auth = checkAuth(req, ["kasir", "admin"]);
    if (!auth.authorized) {
      return send(res, 401, { error: auth.error });
    }
    
    const data = await body(req);
    const holds = readJSON("hold.json", []);
    
    const hold = {
      holdId: Date.now(),
      nama: data.nama || `Hold ${new Date().toLocaleTimeString("id-ID")}`,
      items: data.items || [],
      kasir: data.kasir || auth.user.username,
      createdAt: Date.now(),
      expiresAt: Date.now() + HOLD_EXPIRE_MS
    };
    
    holds.push(hold);
    writeJSON("hold.json", holds);
    
    return send(res, 200, { 
      success: true, 
      holdId: hold.holdId,
      message: "Transaksi berhasil ditahan"
    });
  }

  if (p === "/api/hold/get" && req.method === "GET") {
    const auth = checkAuth(req, ["kasir", "admin"]);
    if (!auth.authorized) {
      return send(res, 401, { error: auth.error });
    }
    
    const query = url.parse(req.url, true).query;
    const holds = readJSON("hold.json", []);
    const hold = holds.find(x => String(x.holdId) === String(query.holdId));
    
    if (!hold) {
      return send(res, 404, { error: "Hold transaksi tidak ditemukan" });
    }
    
    return send(res, 200, hold);
  }

  if (p === "/api/hold/delete" && req.method === "POST") {
    const auth = checkAuth(req, ["kasir", "admin"]);
    if (!auth.authorized) {
      return send(res, 401, { error: auth.error });
    }
    
    const { holdId } = await body(req);
    const holds = readJSON("hold.json", []);
    const filtered = holds.filter(x => x.holdId !== holdId);
    
    writeJSON("hold.json", filtered);
    return send(res, 200, { 
      success: true, 
      message: "Hold transaksi berhasil dihapus" 
    });
  }

  // =========================
  // TRANSAKSI FINAL - FIXED FORMAT
  // =========================
  if (p === "/api/transaksi/add" && req.method === "POST") {
    const auth = checkAuth(req, ["kasir", "admin"]);
    if (!auth.authorized) {
      return send(res, 401, { error: auth.error });
    }
    
    const data = await body(req);
    const produk = readJSON("produk.json", []);
    const transaksi = readJSON("transaksi.json", []);
    
    // Validasi items
    if (!data.items || data.items.length === 0) {
      return send(res, 400, { error: "Keranjang kosong" });
    }
    
    // Update stok produk
    const stokErrors = [];
    data.items.forEach(item => {
      const produkItem = produk.find(p => p.barcode === item.barcode);
      if (produkItem) {
        const stokLama = produkItem.stok || 0;
        const qty = Number(item.qty || 0);
        
        if (qty > stokLama) {
          stokErrors.push({
            barcode: item.barcode,
            nama: item.nama,
            stok_tersedia: stokLama,
            qty_diminta: qty
          });
        } else {
          produkItem.stok = Math.max(0, stokLama - qty);
          produkItem.last_sold = new Date().toISOString();
        }
      }
    });
    
    if (stokErrors.length > 0) {
      return send(res, 400, { 
        error: "Stok tidak mencukupi", 
        details: stokErrors 
      });
    }
    
    const now = new Date();
    const transactionId = Date.now();
    
    const transaksiItem = {
      id: transactionId,
      tanggal: now.toLocaleDateString("id-ID"),
      jam: now.toLocaleTimeString("id-ID", { hour12: false }),
      tanggal_iso: now.toISOString(),
      jenis: data.jenis || "TUNAI",
      items: data.items.map(item => ({
        barcode: item.barcode,
        nama: item.nama,
        harga: Number(item.harga || 0),
        qty: Number(item.qty || 0),
        subtotal: Number(item.harga || 0) * Number(item.qty || 0)
      })),
      total: data.total || 0,
      diskon: data.diskon || 0,
      subtotal: data.subtotal || data.total || 0,
      customer: data.customer || null,
      kasir: data.kasir || auth.user.username,
      extra: data.extra || {},
      promo: data.promo || null,
      created_at: now.toISOString()
    };
    
    transaksi.push(transaksiItem);
    
    // --- LOGIKA TAMBAH POIN OTOMATIS ---
    const memberKode = data.member_id || data.kode_member;
    
    if (memberKode) {
        const members = readJSON("member.json", []);
        const index = members.findIndex(m => m.kode_member === String(memberKode));
        
        if (index !== -1) {
            const totalBelanja = Number(data.subtotal || data.total || 0);
            const poinDidapat = Math.floor(totalBelanja / 10000);
            
            if (poinDidapat > 0) {
                const poinLama = members[index].total_poin || 0;
                members[index].total_poin = poinLama + poinDidapat;
                
                writeJSON("member.json", members);
                
                const poinHistory = readJSON("poin_history.json", []);
                poinHistory.push({
                    id: Date.now(),
                    member_id: members[index].id,
                    member_nama: members[index].nama,
                    jenis: "TRANSAKSI",
                    poin: poinDidapat,
                    poin_sebelum: poinLama,
                    poin_sesudah: poinLama + poinDidapat,
                    transaksi_id: transactionId,
                    created_at: new Date().toISOString()
                });
                writeJSON("poin_history.json", poinHistory);
                
                console.log(`✅ Member ${members[index].nama} dapat +${poinDidapat} poin dari transaksi Rp ${totalBelanja}`);
            }
        }
    }
    // -------------------------------------
    writeJSON("produk.json", produk);
    writeJSON("transaksi.json", transaksi);
    
    if (data.holdId) {
      const holds = readJSON("hold.json", []);
      const filteredHolds = holds.filter(x => x.holdId !== data.holdId);
      writeJSON("hold.json", filteredHolds);
    }
    
    lastTransactionTime = Date.now();
    
    console.log(`✅ Transaksi ${transactionId} berhasil: ${data.jenis} - Rp ${data.total} (Diskon: Rp ${data.diskon || 0})`);
    
    return send(res, 200, { 
      success: true, 
      id: transactionId,
      message: "Transaksi berhasil disimpan",
      data: transaksiItem
    });
  }

  // =========================
  // TRANSAKSI SHIFT (UNTUK TUTUP KASIR)
  // =========================
  if (p === "/api/transaksi/shift" && req.method === "GET") {
    const auth = checkAuth(req, ["kasir", "admin"]);
    if (!auth.authorized) {
      return send(res, 401, { error: auth.error });
    }
    
    const transaksi = readJSON("transaksi.json", []);
    const today = new Date().toLocaleDateString("id-ID");
    const user = auth.user;
    
    let filtered = transaksi;
    if (user.role === "kasir") {
      filtered = transaksi.filter(t => 
        t.kasir === user.username && t.tanggal === today
      );
    } else {
      filtered = transaksi.filter(t => t.tanggal === today);
    }
    
    return send(res, 200, filtered);
  }

  // =========================
  // TRANSAKSI SEMUA (UNTUK LAPORAN - ADMIN ONLY)
  // =========================
  if (p === "/api/transaksi/all" && req.method === "GET") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const transaksi = readJSON("transaksi.json", []);
    return send(res, 200, transaksi);
  }

  // =========================
  // STRUK
  // =========================
  if (p === "/api/transaksi/get" && req.method === "GET") {
    const auth = checkAuth(req, ["kasir", "admin"]);
    if (!auth.authorized) {
      return send(res, 401, { error: auth.error });
    }
    
    const query = url.parse(req.url, true).query;
    const transaksi = readJSON("transaksi.json", []);
    const found = transaksi.find(x => String(x.id) === String(query.id));
    
    if (!found) {
      return send(res, 404, { error: "Transaksi tidak ditemukan" });
    }
    
    return send(res, 200, found);
  }

  // =========================
  // LAPORAN PENJUALAN DENGAN FILTER
  // =========================
  if (p === "/api/laporan/penjualan" && req.method === "GET") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const query = url.parse(req.url, true).query;
    const start = query.start; // format: DD/MM/YYYY
    const end = query.end;

    const transaksi = readJSON("transaksi.json", []);

    let data = transaksi.filter(t => t.tanggal);

    if (start && end) {
      const s = parseIDDate(start);
      const e = parseIDDate(end);
      
      if (s && e) {
        data = transaksi.filter(t => {
          if (!t.tanggal) return false;
          const tgl = parseIDDate(t.tanggal);
          return tgl && tgl >= s && tgl <= e;
        });
      }
    }

    return send(res, 200, data);
  }

  // =========================
  // LAPORAN KAS (DARI TRANSAKSI)
  // =========================
  if (p === "/api/laporan/kas" && req.method === "GET") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const transaksi = readJSON("transaksi.json", []);
    
    const kasData = [];
    
    transaksi.forEach(t => {
      if (!t.tanggal) return;
      
      let jenis = "toko";
      let jenisText = "Kas Toko (Tunai)";
      
      if (t.jenis === "TUNAI") {
        jenis = "toko";
        jenisText = "Kas Toko (Tunai)";
      } else if (t.jenis === "NON_TUNAI") {
        const extra = t.extra || {};
        const bank = String(extra.bank || "").toUpperCase().trim();
        const metode = String(extra.metode || "").toUpperCase().trim();
        const ref = String(extra.ref || "").toUpperCase().trim();
        
        if (bank === "BCA" || metode === "BCA" || ref.includes("BCA")) {
          jenis = "bca";
          jenisText = "Kas Bank BCA (Non Tunai)";
        } 
        else if (bank === "MANDIRI" || metode === "MANDIRI" || ref.includes("MANDIRI")) {
          jenis = "mandiri";
          jenisText = "Kas Bank MANDIRI (Non Tunai)";
        }
        else if (bank === "BRI" || metode === "BRI" || ref.includes("BRI")) {
          jenis = "bri";
          jenisText = "Kas Bank BRI (Non Tunai)";
        }
        else if (bank === "BNI" || metode === "BNI" || ref.includes("BNI")) {
          jenis = "bni";
          jenisText = "Kas Bank BNI (Non Tunai)";
        }
        else if (metode === "QRIS" || metode.includes("QR") || bank === "QRIS") {
          jenis = "qris";
          jenisText = "Kas QRIS (Non Tunai)";
        }
        else if (metode === "EDC" || metode.includes("EDC") || bank === "EDC") {
          jenis = "edc";
          jenisText = "Kas EDC (Non Tunai)";
        }
        else if (metode === "TRANSFER" || metode.includes("TRANSFER") || bank === "TRANSFER") {
          jenis = "transfer";
          jenisText = "Kas Transfer (Non Tunai)";
        }
        else {
          jenis = "non_tunai_lain";
          jenisText = "Kas Non Tunai (Lainnya)";
        }
      }
      
      kasData.push({
        tanggal: t.tanggal,
        jam: t.jam || "",
        jenis: jenis,
        jenisText: jenisText,
        jumlah: t.subtotal || t.total || 0,
        transaksiId: t.id,
        kasir: t.kasir || "Kasir",
        metode: t.extra?.metode || "",
        bank: t.extra?.bank || "",
        ref: t.extra?.ref || ""
      });
    });
    
    kasData.sort((a, b) => {
      if (!a.tanggal || !b.tanggal) {
        if (!a.tanggal && !b.tanggal) return 0;
        if (!a.tanggal) return 1;
        if (!b.tanggal) return -1;
      }
      
      try {
        const [d1, m1, y1] = a.tanggal.split('/');
        const [d2, m2, y2] = b.tanggal.split('/');
        
        if (!d1 || !m1 || !y1 || !d2 || !m2 || !y2) return 0;
        
        const date1 = new Date(y1, m1-1, d1);
        const date2 = new Date(y2, m2-1, d2);
        
        if (isNaN(date1.getTime()) || isNaN(date2.getTime())) return 0;
        
        if (date1.getTime() === date2.getTime()) {
          return (b.jam || "").localeCompare(a.jam || "");
        }
        return date2 - date1;
      } catch (error) {
        return 0;
      }
    });
    
    console.log(`💰 Laporan Kas: ${kasData.length} transaksi`);
    
    return send(res, 200, kasData);
  }

  // =========================
  // LAPORAN HARIAN - ENDPOINT UTAMA (DIPERBAIKI)
  // =========================
  if (p === "/api/laporan/harian" && req.method === "GET") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const query = url.parse(req.url, true).query;
    const periode = query.periode || "30"; // default 30 hari
    
    const transaksi = readJSON("transaksi.json", []);
    const produk = readJSON("produk.json", []);
    
    console.log(`📊 Laporan harian requested: periode=${periode}, total transaksi=${transaksi.length}`);
    
    // Filter transaksi berdasarkan periode
    let filteredTransaksi = transaksi.filter(t => t.tanggal);
    
    console.log(`📊 Transaksi dengan tanggal: ${filteredTransaksi.length}`);
    
    if (periode !== "all") {
      const days = parseInt(periode);
      if (!isNaN(days)) {
        const startDate = getDaysAgo(days);
        console.log(`📊 Filter dari tanggal: ${formatIDDate(startDate)} (${days} hari terakhir)`);
        
        filteredTransaksi = filteredTransaksi.filter(t => {
          if (!t.tanggal) return false;
          const tgl = parseIDDate(t.tanggal);
          return tgl && tgl >= startDate;
        });
      }
    }
    
    console.log(`📊 Transaksi setelah filter: ${filteredTransaksi.length}`);
    
    const result = processHarianData(filteredTransaksi, produk);
    
    console.log(`📊 Data harian dihasilkan: ${result.length} hari`);
    
    // Jika tidak ada data, kembalikan array kosong dengan pesan
    if (result.length === 0) {
      console.log("📊 Tidak ada data transaksi untuk periode ini");
      return send(res, 200, []);
    }
    
    return send(res, 200, result);
  }

  // =========================
  // LAPORAN HARIAN DENGAN PATH VARIABLE
  // =========================
  if (p.startsWith("/api/laporan/harian/") && req.method === "GET") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    // Parse parameter dari URL
    const pathParts = p.split('/');
    const periodeParam = pathParts[pathParts.length - 1];
    
    console.log(`📊 Laporan harian path: ${p}, periodeParam: ${periodeParam}`);
    
    // Jika endpoint /api/laporan/harian/custom
    if (periodeParam === "custom") {
      const query = url.parse(req.url, true).query;
      const dari = query.dari; // format: YYYY-MM-DD
      const sampai = query.sampai; // format: YYYY-MM-DD
      
      console.log(`📊 Custom range: dari=${dari}, sampai=${sampai}`);
      
      if (!dari || !sampai) {
        return send(res, 400, { error: "Parameter 'dari' dan 'sampai' diperlukan untuk custom range" });
      }
      
      // Konversi dari format YYYY-MM-DD ke DD/MM/YYYY
      const dariParts = dari.split('-');
      const sampaiParts = sampai.split('-');
      
      if (dariParts.length !== 3 || sampaiParts.length !== 3) {
        return send(res, 400, { error: "Format tanggal tidak valid. Gunakan YYYY-MM-DD" });
      }
      
      const dariID = `${dariParts[2]}/${dariParts[1]}/${dariParts[0]}`;
      const sampaiID = `${sampaiParts[2]}/${sampaiParts[1]}/${sampaiParts[0]}`;
      
      const transaksi = readJSON("transaksi.json", []);
      const produk = readJSON("produk.json", []);
      
      // Filter transaksi berdasarkan custom range
      const filteredTransaksi = transaksi.filter(t => {
        if (!t.tanggal) return false;
        
        const tglTransaksi = parseIDDate(t.tanggal);
        const dariDate = parseIDDate(dariID);
        const sampaiDate = parseIDDate(sampaiID);
        
        return tglTransaksi && dariDate && sampaiDate && 
               tglTransaksi >= dariDate && tglTransaksi <= sampaiDate;
      });
      
      console.log(`📊 Custom range transaksi: ${filteredTransaksi.length}`);
      
      const result = processHarianData(filteredTransaksi, produk);
      return send(res, 200, result);
    }
    
    // Jika endpoint /api/laporan/harian/[periode]
    let hari = 30; // default
    
    if (periodeParam === "7") hari = 7;
    else if (periodeParam === "30") hari = 30;
    else if (periodeParam === "90") hari = 90;
    else if (periodeParam === "180") hari = 180;
    else if (periodeParam === "365") hari = 365;
    else {
      // Jika bukan angka, mungkin endpoint lain
      return send(res, 404, { error: "Endpoint tidak ditemukan" });
    }
    
    const transaksi = readJSON("transaksi.json", []);
    const produk = readJSON("produk.json", []);
    
    // Filter transaksi berdasarkan periode
    const startDate = getDaysAgo(hari);
    const filteredTransaksi = transaksi.filter(t => {
      if (!t.tanggal) return false;
      const tgl = parseIDDate(t.tanggal);
      return tgl && tgl >= startDate;
    });
    
    console.log(`📊 Periode ${hari} hari: ${filteredTransaksi.length} transaksi`);
    
    const result = processHarianData(filteredTransaksi, produk);
    return send(res, 200, result);
  }

  // =========================
  // TEST ENDPOINT - UNTUK GRAFIK
  // =========================
  if (p === "/api/laporan/harian/test" && req.method === "GET") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    console.log("📊 Generating test data for chart");
    
    // Generate dummy data untuk testing
    const dummyData = [];
    const today = new Date();
    
    for (let i = 29; i >= 0; i--) {
      const date = new Date();
      date.setDate(today.getDate() - i);
      const tanggal = formatIDDate(date);
      
      if (!tanggal) continue;
      
      const transaksi = 3 + Math.floor(Math.random() * 8);
      const pendapatan = transaksi * (Math.floor(Math.random() * 40000) + 15000);
      const keuntungan = pendapatan * 0.3;
      
      dummyData.push({
        tanggal: tanggal,
        transaksi: transaksi,
        pendapatan: pendapatan,
        keuntungan: keuntungan,
        tunai: pendapatan * 0.7,
        non_tunai: pendapatan * 0.3,
        metode_pembayaran: {
          "TUNAI": pendapatan * 0.4,
          "BCA": pendapatan * 0.2,
          "MANDIRI": pendapatan * 0.15,
          "QRIS": pendapatan * 0.15,
          "LAINNYA": pendapatan * 0.1
        }
      });
    }
    
    console.log(`📊 Test data generated: ${dummyData.length} hari`);
    return send(res, 200, dummyData);
  }

  // =========================
  // DASHBOARD SUMMARY - API BARU
  // =========================
  if (p === "/api/dashboard/summary" && req.method === "GET") {
    const auth = checkAuth(req, ["admin", "kasir"]);
    if (!auth.authorized) {
      return send(res, 401, { error: auth.error });
    }
    
    const transaksi = readJSON("transaksi.json", []);
    const produk = readJSON("produk.json", []);
    
    const today = new Date().toLocaleDateString("id-ID");
    const yesterday = new Date(Date.now() - 86400000).toLocaleDateString("id-ID");
    
    // Filter transaksi hari ini dan kemarin
    const todayTransactions = transaksi.filter(t => t.tanggal === today);
    const yesterdayTransactions = transaksi.filter(t => t.tanggal === yesterday);
    
    // Hitung summary
    const summary = {
      // Hari ini
      total_transaksi_hari_ini: todayTransactions.length,
      total_pendapatan_hari_ini: todayTransactions.reduce((sum, t) => sum + (t.total || 0), 0),
      tunai_hari_ini: todayTransactions.filter(t => t.jenis === "TUNAI").reduce((sum, t) => sum + (t.total || 0), 0),
      non_tunai_hari_ini: todayTransactions.filter(t => t.jenis === "NON_TUNAI").reduce((sum, t) => sum + (t.total || 0), 0),
      
      // Kemarin
      total_transaksi_kemarin: yesterdayTransactions.length,
      total_pendapatan_kemarin: yesterdayTransactions.reduce((sum, t) => sum + (t.total || 0), 0),
      
      // Keseluruhan
      total_transaksi_keseluruhan: transaksi.filter(t => t.tanggal).length,
      total_pendapatan_keseluruhan: transaksi.filter(t => t.tanggal).reduce((sum, t) => sum + (t.total || 0), 0),
      
      // Produk
      total_produk: produk.length,
      produk_habis: produk.filter(p => (p.stok || 0) <= 0).length,
      produk_menipis: produk.filter(p => (p.stok || 0) > 0 && (p.stok || 0) <= 5).length,
      
      // Transaksi terbaru
      transaksi_terbaru: transaksi
        .filter(t => t.tanggal)
        .slice(-5)
        .reverse()
        .map(t => ({
          id: t.id,
          tanggal: t.tanggal,
          jam: t.jam,
          jenis: t.jenis,
          total: t.total,
          kasir: t.kasir,
          items_count: t.items ? t.items.length : 0
        }))
    };
    
    return send(res, 200, summary);
  }

  // =========================
  // LAPORAN KAS HARIAN - API BARU DIPERBAIKI
  // =========================
  if (p === "/api/laporan/kas/harian" && req.method === "GET") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const query = url.parse(req.url, true).query;
    const tanggal = query.tanggal; // format: DD/MM/YYYY
    
    const transaksi = readJSON("transaksi.json", []);
    
    let filteredTrs = transaksi.filter(t => t.tanggal);
    
    if (tanggal) {
      filteredTrs = filteredTrs.filter(t => t.tanggal === tanggal);
    }
    
    // Hitung per jenis kas
    const kasHarian = {
      tunai: 0,
      mandiri: 0,
      bri: 0,
      bni: 0,
      bca: 0,
      qris: 0,
      edc: 0,
      transfer: 0,
      lainnya: 0
    };
    
    filteredTrs.forEach(t => {
      if (t.jenis === "TUNAI") {
        kasHarian.tunai += t.subtotal || t.total || 0;
      } else if (t.jenis === "NON_TUNAI") {
        const extra = t.extra || {};
        const bank = String(extra.bank || "").toUpperCase();
        const metode = String(extra.metode || "").toUpperCase();
        const ref = String(extra.ref || "").toUpperCase();
        
        if (bank === "BCA" || metode === "BCA" || ref.includes("BCA")) {
          kasHarian.bca += t.subtotal || t.total || 0;
        } 
        else if (bank === "MANDIRI" || metode === "MANDIRI" || ref.includes("MANDIRI")) {
          kasHarian.mandiri += t.subtotal || t.total || 0;
        }
        else if (bank === "BRI" || metode === "BRI" || ref.includes("BRI")) {
          kasHarian.bri += t.subtotal || t.total || 0;
        }
        else if (bank === "BNI" || metode === "BNI" || ref.includes("BNI")) {
          kasHarian.bni += t.subtotal || t.total || 0;
        }
        else if (metode === "QRIS" || metode.includes("QR") || bank === "QRIS") {
          kasHarian.qris += t.subtotal || t.total || 0;
        }
        else if (metode === "EDC" || metode.includes("EDC") || bank === "EDC") {
          kasHarian.edc += t.subtotal || t.total || 0;
        }
        else if (metode === "TRANSFER" || metode.includes("TRANSFER") || bank === "TRANSFER") {
          kasHarian.transfer += t.subtotal || t.total || 0;
        }
        else {
          kasHarian.lainnya += t.subtotal || t.total || 0;
        }
      }
    });
    
    return send(res, 200, {
      tanggal: tanggal || "Semua Tanggal",
      total_transaksi: filteredTrs.length,
      total_pendapatan: filteredTrs.reduce((sum, t) => sum + (t.subtotal || t.total || 0), 0),
      detail_kas: kasHarian
    });
  }

  // =========================
  // MEMBER MANAGEMENT
  // =========================
  if (p === "/api/member/list" && req.method === "GET") {
    const auth = checkAuth(req, ["admin", "kasir"]);
    if (!auth.authorized) {
      return send(res, 401, { error: auth.error });
    }
    
    return send(res, 200, readJSON("member.json", []));
  }

  if (p === "/api/member/add" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const data = await body(req);
    const members = readJSON("member.json", []);
    
    // Cek duplikasi kode member
    if (members.find(m => m.kode_member === data.kode_member)) {
      return send(res, 409, { error: "Kode member sudah digunakan" });
    }
    
    const newMember = {
      id: Date.now(),
      ...data,
      total_poin: data.total_poin || 0,
      tanggal_daftar: new Date().toISOString().split('T')[0],
      created_at: new Date().toISOString(),
      created_by: auth.user.username
    };
    
    members.push(newMember);
    writeJSON("member.json", members);
    
    return send(res, 200, { 
      success: true, 
      id: newMember.id,
      message: "Member berhasil ditambahkan"
    });
  }

  if (p === "/api/member/update" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const data = await body(req);
    const members = readJSON("member.json", []);
    const index = members.findIndex(m => m.id == data.id);
    
    if (index === -1) {
      return send(res, 404, { error: "Member tidak ditemukan" });
    }
    
    members[index] = { 
      ...members[index], 
      ...data,
      updated_at: new Date().toISOString(),
      updated_by: auth.user.username
    };
    
    writeJSON("member.json", members);
    return send(res, 200, { 
      success: true, 
      message: "Member berhasil diperbarui" 
    });
  }

  if (p === "/api/member/delete" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const { id } = await body(req);
    const members = readJSON("member.json", []);
    const filtered = members.filter(m => m.id != id);
    
    writeJSON("member.json", filtered);
    return send(res, 200, { 
      success: true, 
      message: "Member berhasil dihapus" 
    });
  }

  if (p === "/api/member/cari" && req.method === "POST") {
    const auth = checkAuth(req, ["kasir", "admin"]);
    if (!auth.authorized) {
      return send(res, 401, { error: auth.error });
    }
    
    const { query } = await body(req);
    const members = readJSON("member.json", []);
    
    const filtered = members.filter(m => {
      const searchStr = query.toLowerCase();
      return (
        m.kode_member.toLowerCase().includes(searchStr) ||
        m.nama.toLowerCase().includes(searchStr) ||
        (m.telp && m.telp.includes(query))
      );
    });
    
    return send(res, 200, filtered);
  }

  if (p === "/api/member/tambah-poin" && req.method === "POST") {
    const auth = checkAuth(req, ["kasir", "admin"]);
    if (!auth.authorized) {
      return send(res, 401, { error: auth.error });
    }
    
    const { memberId, poin, transaksiId } = await body(req);
    const members = readJSON("member.json", []);
    const index = members.findIndex(m => m.id == memberId);
    
    if (index === -1) {
      return send(res, 404, { error: "Member tidak ditemukan" });
    }
    
    const poinLama = members[index].total_poin || 0;
    const poinBaru = poinLama + (poin || 0);
    
    members[index].total_poin = poinBaru;
    members[index].last_transaksi = transaksiId || null;
    members[index].last_poin_update = new Date().toISOString();
    
    writeJSON("member.json", members);
    
    // Simpan history poin
    const poinHistory = readJSON("poin_history.json", []);
    poinHistory.push({
      id: Date.now(),
      member_id: memberId,
      member_nama: members[index].nama,
      poin: poin,
      poin_sebelum: poinLama,
      poin_sesudah: poinBaru,
      transaksi_id: transaksiId,
      created_at: new Date().toISOString(),
      created_by: auth.user.username
    });
    writeJSON("poin_history.json", poinHistory);
    
    return send(res, 200, { 
      success: true, 
      total_poin: poinBaru,
      message: `Poin berhasil ditambahkan: +${poin} poin`
    });
  }

  // =========================
  // PROMO MANAGEMENT
  // =========================
  if (p === "/api/promo/list" && req.method === "GET") {
    const auth = checkAuth(req, ["admin", "kasir"]);
    if (!auth.authorized) {
      return send(res, 401, { error: auth.error });
    }
    
    const promos = readJSON("promo.json", []);
    
    // Filter only active promos for kasir
    if (auth.user.role === "kasir") {
      const now = new Date();
      const activePromos = promos.filter(promo => {
        if (promo.status !== "AKTIF") return false;
        
        const mulai = new Date(promo.tgl_mulai);
        const selesai = new Date(promo.tgl_selesai);
        return now >= mulai && now <= selesai;
      });
      
      return send(res, 200, activePromos);
    }
    
    return send(res, 200, promos);
  }

  if (p === "/api/promo/add" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const data = await body(req);
    const promos = readJSON("promo.json", []);
    
    // Check duplicate kode
    if (promos.find(p => p.kode === data.kode)) {
      return send(res, 409, { error: "Kode promo sudah digunakan" });
    }
    
    const newPromo = {
      id: Date.now(),
      ...data,
      created_at: new Date().toISOString(),
      created_by: auth.user.username,
      updated_at: new Date().toISOString()
    };
    
    promos.push(newPromo);
    writeJSON("promo.json", promos);
    
    return send(res, 200, { 
      success: true, 
      id: newPromo.id,
      message: "Promo berhasil ditambahkan"
    });
  }

  if (p === "/api/promo/cek" && req.method === "POST") {
    const auth = checkAuth(req, ["kasir", "admin"]);
    if (!auth.authorized) {
      return send(res, 401, { error: auth.error });
    }
    
    const { kode, items, total } = await body(req);
    const promos = readJSON("promo.json", []);
    const produk = readJSON("produk.json", []);
    
    // Find promo by kode
    const promo = promos.find(p => p.kode === kode && p.status === "AKTIF");
    
    if (!promo) {
      return send(res, 404, { error: "Promo tidak ditemukan atau tidak aktif" });
    }
    
    // Check date validity
    const now = new Date();
    const mulai = new Date(promo.tgl_mulai);
    const selesai = new Date(promo.tgl_selesai);
    
    if (now < mulai) {
      return send(res, 400, { error: "Promo belum mulai berlaku" });
    }
    
    if (now > selesai) {
      return send(res, 400, { error: "Promo sudah kadaluarsa" });
    }
    
    // Check promo conditions
    let isValid = false;
    let errorMessage = "";
    
    if (promo.tipe === "ITEM") {
      // Check if target item exists in cart
      const itemExists = items.some(item => item.barcode === promo.target);
      if (!itemExists) {
        errorMessage = "Produk promo tidak ada dalam keranjang";
      } else {
        isValid = true;
        // Get product name for display
        const product = produk.find(p => p.barcode === promo.target);
        if (product) {
          promo.target_nama = product.nama;
        }
      }
    } else if (promo.tipe === "TOTAL") {
      // Check minimum purchase
      if (total >= (promo.min_belanja || 0)) {
        isValid = true;
      } else {
        errorMessage = `Minimal belanja ${formatRupiah(promo.min_belanja || 0)}`;
      }
    } else if (promo.tipe === "CATEGORY") {
      // Check if any item in cart belongs to the category
      // This requires category data in produk.json
      // For now, just accept it
      isValid = true;
    } else if (promo.tipe === "BUY_X_GET_Y" || promo.diskon_tipe === "BUY_GET") {
      // Check for BUY X GET Y promo
      const targetItem = items.find(item => item.barcode === promo.target);
      if (targetItem && targetItem.qty >= (promo.buy_x || 1)) {
        isValid = true;
      } else {
        errorMessage = `Beli ${promo.buy_x || 1} item untuk dapat gratis ${promo.get_y || 1}`;
      }
    }
    
    if (!isValid) {
      return send(res, 400, { error: errorMessage || "Promo tidak memenuhi syarat" });
    }
    
    return send(res, 200, promo);
  }

  if (p === "/api/promo/update-status" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const { id, status } = await body(req);
    const promos = readJSON("promo.json", []);
    const index = promos.findIndex(p => p.id == id);
    
    if (index === -1) {
      return send(res, 404, { error: "Promo tidak ditemukan" });
    }
    
    promos[index].status = status;
    promos[index].updated_at = new Date().toISOString();
    promos[index].updated_by = auth.user.username;
    
    writeJSON("promo.json", promos);
    return send(res, 200, { 
      success: true, 
      message: `Status promo diubah menjadi ${status}`
    });
  }

  if (p === "/api/promo/delete" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const { id } = await body(req);
    const promos = readJSON("promo.json", []);
    const filtered = promos.filter(p => p.id != id);
    
    writeJSON("promo.json", filtered);
    return send(res, 200, { 
      success: true, 
      message: "Promo berhasil dihapus" 
    });
  }

  if (p === "/api/promo/get" && req.method === "GET") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const query = url.parse(req.url, true).query;
    const promos = readJSON("promo.json", []);
    const promo = promos.find(p => p.id == query.id);
    
    if (!promo) {
      return send(res, 404, { error: "Promo tidak ditemukan" });
    }
    
    return send(res, 200, promo);
  }

  // =========================
  // LAPORAN - DATA MANUAL (PAJAK, KASBON, DLL)
  // =========================
  
  // Pajak
  if (p === "/api/laporan/pajak" && req.method === "GET") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    return send(res, 200, readJSON("pajak.json", []));
  }
  
  if (p === "/api/laporan/pajak" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const data = await body(req);
    const pajak = readJSON("pajak.json", []);
    
    pajak.push({ 
      ...data, 
      id: Date.now(),
      created_at: new Date().toISOString(),
      created_by: auth.user.username
    });
    
    writeJSON("pajak.json", pajak);
    return send(res, 200, { 
      success: true, 
      message: "Data pajak berhasil disimpan" 
    });
  }
  
  if (p === "/api/laporan/pajak/delete" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const { id } = await body(req);
    const pajak = readJSON("pajak.json", []);
    const filtered = pajak.filter(p => p.id != id);
    
    writeJSON("pajak.json", filtered);
    return send(res, 200, { 
      success: true, 
      message: "Data pajak berhasil dihapus" 
    });
  }

  // Kasbon
  if (p === "/api/laporan/kasbon" && req.method === "GET") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    return send(res, 200, readJSON("kasbon.json", []));
  }
  
  if (p === "/api/laporan/kasbon" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const data = await body(req);
    const kasbon = readJSON("kasbon.json", []);
    
    kasbon.push({ 
      ...data, 
      id: Date.now(),
      created_at: new Date().toISOString(),
      created_by: auth.user.username
    });
    
    writeJSON("kasbon.json", kasbon);
    return send(res, 200, { 
      success: true, 
      message: "Data kasbon berhasil disimpan" 
    });
  }
  
  if (p === "/api/laporan/kasbon/delete" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const { id } = await body(req);
    const kasbon = readJSON("kasbon.json", []);
    const filtered = kasbon.filter(k => k.id != id);
    
    writeJSON("kasbon.json", filtered);
    return send(res, 200, { 
      success: true, 
      message: "Data kasbon berhasil dihapus" 
    });
  }

  // Selisih
  if (p === "/api/laporan/selisih" && req.method === "GET") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    return send(res, 200, readJSON("selisih.json", []));
  }
  
  if (p === "/api/laporan/selisih" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const data = await body(req);
    const selisih = readJSON("selisih.json", []);
    
    selisih.push({ 
      ...data, 
      id: Date.now(),
      created_at: new Date().toISOString(),
      created_by: auth.user.username
    });
    
    writeJSON("selisih.json", selisih);
    return send(res, 200, { 
      success: true, 
      message: "Data selisih berhasil disimpan" 
    });
  }
  
  if (p === "/api/laporan/selisih/delete" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const { id } = await body(req);
    const selisih = readJSON("selisih.json", []);
    const filtered = selisih.filter(s => s.id != id);
    
    writeJSON("selisih.json", filtered);
    return send(res, 200, { 
      success: true, 
      message: "Data selisih berhasil dihapus" 
    });
  }

  // Tempo
  if (p === "/api/laporan/tempo" && req.method === "GET") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    return send(res, 200, readJSON("tempo.json", []));
  }
  
  if (p === "/api/laporan/tempo" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const data = await body(req);
    const tempo = readJSON("tempo.json", []);
    
    tempo.push({ 
      ...data, 
      id: Date.now(),
      created_at: new Date().toISOString(),
      created_by: auth.user.username
    });
    
    writeJSON("tempo.json", tempo);
    return send(res, 200, { 
      success: true, 
      message: "Data tempo berhasil disimpan" 
    });
  }
  
  if (p === "/api/laporan/tempo/delete" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const { id } = await body(req);
    const tempo = readJSON("tempo.json", []);
    const filtered = tempo.filter(t => t.id != id);
    
    writeJSON("tempo.json", filtered);
    return send(res, 200, { 
      success: true, 
      message: "Data tempo berhasil dihapus" 
    });
  }

  // Pengeluaran
  if (p === "/api/laporan/pengeluaran" && req.method === "GET") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    return send(res, 200, readJSON("pengeluaran.json", []));
  }
  
  if (p === "/api/laporan/pengeluaran" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const data = await body(req);
    const pengeluaran = readJSON("pengeluaran.json", []);
    
    pengeluaran.push({ 
      ...data, 
      id: Date.now(),
      created_at: new Date().toISOString(),
      created_by: auth.user.username
    });
    
    writeJSON("pengeluaran.json", pengeluaran);
    return send(res, 200, { 
      success: true, 
      message: "Data pengeluaran berhasil disimpan" 
    });
  }
  
  if (p === "/api/laporan/pengeluaran/delete" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const { id } = await body(req);
    const pengeluaran = readJSON("pengeluaran.json", []);
    const filtered = pengeluaran.filter(p => p.id != id);
    
    writeJSON("pengeluaran.json", filtered);
    return send(res, 200, { 
      success: true, 
      message: "Data pengeluaran berhasil dihapus" 
    });
  }

  // Tutup Kasir
  if (p === "/api/laporan/tutup-kasir" && req.method === "POST") {
    const auth = checkAuth(req, ["kasir", "admin"]);
    if (!auth.authorized) {
      return send(res, 401, { error: auth.error });
    }
    
    const data = await body(req);
    const tutupKasir = readJSON("tutup_kasir.json", []);
    
    const laporan = { 
      ...data, 
      id: Date.now(),
      tanggal: new Date().toISOString(),
      tanggal_format: new Date().toLocaleDateString("id-ID"),
      jam_format: new Date().toLocaleTimeString("id-ID", { hour12: false }),
      created_by: auth.user.username
    };
    
    tutupKasir.push(laporan);
    writeJSON("tutup_kasir.json", tutupKasir);
    
    console.log(`📊 Tutup Kasir oleh ${auth.user.username}: Saldo Akhir ${data.saldo_akhir}`);
    
    return send(res, 200, { 
      success: true, 
      message: "Laporan tutup kasir berhasil disimpan" 
    });
  }

  // =========================
  // API UNTUK DASHBOARD - TRANSAKSI HARIAN DETAIL DIPERBAIKI
  // =========================
  if (p === "/api/dashboard/transaksi-harian" && req.method === "GET") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const query = url.parse(req.url, true).query;
    const tanggal = query.tanggal || new Date().toLocaleDateString("id-ID");
    
    const transaksi = readJSON("transaksi.json", []);
    const filtered = transaksi.filter(t => t.tanggal === tanggal);
    
    // Hitung summary per jenis pembayaran
    const summary = {
      tanggal: tanggal,
      total_transaksi: filtered.length,
      total_pendapatan: filtered.reduce((sum, t) => sum + (t.total || 0), 0),
      tunai: filtered.filter(t => t.jenis === "TUNAI").reduce((sum, t) => sum + (t.total || 0), 0),
      non_tunai: filtered.filter(t => t.jenis === "NON_TUNAI").reduce((sum, t) => sum + (t.total || 0), 0),
      detail_transaksi: filtered.map(t => ({
        id: t.id,
        jam: t.jam,
        jenis: t.jenis,
        total: t.total,
        kasir: t.kasir,
        items_count: t.items ? t.items.length : 0,
        extra: t.extra || {}
      }))
    };
    
    return send(res, 200, summary);
  }

  // =========================
  // DEBUG ENDPOINT - UNTUK TROUBLESHOOTING
  // =========================
  if (p === "/api/debug/transaksi" && req.method === "GET") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const transaksi = readJSON("transaksi.json", []);
    const transaksiDenganTanggal = transaksi.filter(t => t.tanggal);
    const transaksiTanpaTanggal = transaksi.filter(t => !t.tanggal);
    const nonTunai = transaksiDenganTanggal.filter(t => t.jenis === "NON_TUNAI");
    
    return send(res, 200, {
      total_transaksi: transaksi.length,
      total_dengan_tanggal: transaksiDenganTanggal.length,
      total_tanpa_tanggal: transaksiTanpaTanggal.length,
      total_non_tunai: nonTunai.length,
      transaksi_tanpa_tanggal: transaksiTanpaTanggal.map(t => ({
        id: t.id,
        jenis: t.jenis,
        total: t.total,
        kasir: t.kasir,
        items_count: t.items ? t.items.length : 0
      })),
      non_tunai_details: nonTunai.map(t => ({
        id: t.id,
        tanggal: t.tanggal,
        total: t.total,
        extra: t.extra,
        bank: t.extra?.bank,
        metode: t.extra?.metode,
        ref: t.extra?.ref
      })),
      last_10_transactions: transaksiDenganTanggal.slice(-10).reverse()
    });
  }

  // =========================
  // CLEANUP DATA - HAPUS TRANSAKSI TANPA TANGGAL
  // =========================
  if (p === "/api/cleanup/transaksi" && req.method === "POST") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const transaksi = readJSON("transaksi.json", []);
    const transaksiDenganTanggal = transaksi.filter(t => t.tanggal);
    const transaksiTanpaTanggal = transaksi.filter(t => !t.tanggal);
    
    // Simpan hanya transaksi dengan tanggal
    writeJSON("transaksi.json", transaksiDenganTanggal);
    
    console.log(`🧹 Cleanup: ${transaksiTanpaTanggal.length} transaksi tanpa tanggal dihapus`);
    
    return send(res, 200, { 
      success: true, 
      message: `Cleanup berhasil. ${transaksiTanpaTanggal.length} transaksi tanpa tanggal dihapus`,
      removed_count: transaksiTanpaTanggal.length,
      remaining_count: transaksiDenganTanggal.length
    });
  }

// =========================
// LAPORAN BARANG TERLARIS - ENDPOINT BARU
// =========================
if (p === "/api/laporan/barang-terlaris" && req.method === "GET") {
  const auth = checkAuth(req, ["admin"]);
  if (!auth.authorized) {
    return send(res, 403, { error: auth.error });
  }
  
  const query = url.parse(req.url, true).query;
  const periode = query.periode || "30"; // default 30 hari
  
  const transaksi = readJSON("transaksi.json", []);
  const produk = readJSON("produk.json", []);
  
  // Filter transaksi berdasarkan periode
  let filteredTransaksi = transaksi.filter(t => t.tanggal);
  
  if (periode !== "all") {
    const days = parseInt(periode);
    if (!isNaN(days)) {
      const startDate = getDaysAgo(days);
      filteredTransaksi = filteredTransaksi.filter(t => {
        if (!t.tanggal) return false;
        const tgl = parseIDDate(t.tanggal);
        return tgl && tgl >= startDate;
      });
    }
  }
  
  // Hitung penjualan per barang
  const penjualanBarang = {};
  
  filteredTransaksi.forEach(t => {
    (t.items || []).forEach(item => {
      const barcode = item.barcode;
      if (!penjualanBarang[barcode]) {
        penjualanBarang[barcode] = {
          barcode: barcode,
          nama: item.nama || "Unknown",
          qty_terjual: 0,
          total_penjualan: 0,
          qty_transaksi: 0,
          rata_per_transaksi: 0,
          persentase_penjualan: 0
        };
      }
      
      const qty = Number(item.qty || 0);
      const subtotal = Number(item.subtotal || (item.harga || 0) * qty);
      
      penjualanBarang[barcode].qty_terjual += qty;
      penjualanBarang[barcode].total_penjualan += subtotal;
      penjualanBarang[barcode].qty_transaksi += 1;
    });
  });
  
  // Hitung total penjualan keseluruhan
  const totalQtyTerjual = Object.values(penjualanBarang)
    .reduce((sum, item) => sum + item.qty_terjual, 0);
  
  const totalPenjualan = Object.values(penjualanBarang)
    .reduce((sum, item) => sum + item.total_penjualan, 0);
  
  // Konversi ke array dan tambahkan info produk + persentase
  let result = Object.values(penjualanBarang).map(item => {
    const produkInfo = produk.find(p => p.barcode === item.barcode) || {};
    
    return {
      ...item,
      kategori: produkInfo.kategori || "-",
      harga_beli: produkInfo.harga_beli || 0,
      harga_jual: produkInfo.harga_pcs || 0,
      stok: produkInfo.stok || 0,
      keuntungan_per_item: (produkInfo.harga_pcs || 0) - (produkInfo.harga_beli || 0),
      total_keuntungan: ((produkInfo.harga_pcs || 0) - (produkInfo.harga_beli || 0)) * item.qty_terjual,
      rata_per_transaksi: item.qty_transaksi > 0 ? item.total_penjualan / item.qty_transaksi : 0,
      persentase_penjualan: totalQtyTerjual > 0 ? (item.qty_terjual / totalQtyTerjual) * 100 : 0,
      last_sold: produkInfo.last_sold || "-"
    };
  });
  
  // Urutkan berdasarkan qty terjual (terlaris)
  result.sort((a, b) => b.qty_terjual - a.qty_terjual);
  
  // Tambahkan ranking
  result = result.map((item, index) => ({
    ...item,
    ranking: index + 1
  }));
  
  return send(res, 200, {
    data: result,
    summary: {
      total_barang: result.length,
      total_qty_terjual: totalQtyTerjual,
      total_penjualan: totalPenjualan,
      periode: periode,
      rata_penjualan_per_barang: result.length > 0 ? totalQtyTerjual / result.length : 0
    }
  });
}

// =========================
// LAPORAN BARANG JARANG LAKU - ENDPOINT BARU
// =========================
if (p === "/api/laporan/barang-jarang-laku" && req.method === "GET") {
  const auth = checkAuth(req, ["admin"]);
  if (!auth.authorized) {
    return send(res, 403, { error: auth.error });
  }
  
  const query = url.parse(req.url, true).query;
  const periode = query.periode || "90"; // default 90 hari
  const filter = query.filter || "all";
  
  const transaksi = readJSON("transaksi.json", []);
  const produk = readJSON("produk.json", []);
  
  // Filter transaksi berdasarkan periode
  let filteredTransaksi = transaksi.filter(t => t.tanggal);
  
  if (periode !== "all") {
    const days = parseInt(periode);
    if (!isNaN(days)) {
      const startDate = getDaysAgo(days);
      filteredTransaksi = filteredTransaksi.filter(t => {
        if (!t.tanggal) return false;
        const tgl = parseIDDate(t.tanggal);
        return tgl && tgl >= startDate;
      });
    }
  }
  
  // Hitung penjualan per barang
  const penjualanBarang = {};
  
  filteredTransaksi.forEach(t => {
    (t.items || []).forEach(item => {
      const barcode = item.barcode;
      if (!penjualanBarang[barcode]) {
        penjualanBarang[barcode] = {
          qty_terjual: 0,
          total_penjualan: 0,
          transaksi_terakhir: t.tanggal,
          hari_sejak_terakhir_jual: 0
        };
      }
      
      const qty = Number(item.qty || 0);
      const subtotal = Number(item.subtotal || (item.harga || 0) * qty);
      
      penjualanBarang[barcode].qty_terjual += qty;
      penjualanBarang[barcode].total_penjualan += subtotal;
      
      // Update transaksi terakhir
      const tglTransaksi = parseIDDate(t.tanggal);
      const tglTerakhir = parseIDDate(penjualanBarang[barcode].transaksi_terakhir);
      
      if (tglTransaksi && tglTerakhir && tglTransaksi > tglTerakhir) {
        penjualanBarang[barcode].transaksi_terakhir = t.tanggal;
      }
    });
  });
  
  // Hitung hari sejak penjualan terakhir
  const today = new Date();
  Object.keys(penjualanBarang).forEach(barcode => {
    const item = penjualanBarang[barcode];
    if (item.transaksi_terakhir) {
      const lastSoldDate = parseIDDate(item.transaksi_terakhir);
      if (lastSoldDate) {
        const diffTime = Math.abs(today - lastSoldDate);
        const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
        item.hari_sejak_terakhir_jual = diffDays;
      }
    }
  });
  
  // Gabungkan dengan data produk
  let result = produk.map(produkItem => {
    const penjualan = penjualanBarang[produkItem.barcode] || {
      qty_terjual: 0,
      total_penjualan: 0,
      transaksi_terakhir: "-",
      hari_sejak_terakhir_jual: periode === "all" ? 999 : parseInt(periode)
    };
    
    const lastSoldDate = penjualan.transaksi_terakhir === "-" ? null : parseIDDate(penjualan.transaksi_terakhir);
    const hariSejakTerakhirJual = lastSoldDate 
      ? Math.ceil(Math.abs(today - lastSoldDate) / (1000 * 60 * 60 * 24))
      : parseInt(periode);
    
    return {
      barcode: produkItem.barcode,
      nama: produkItem.nama || "-",
      kategori: produkItem.kategori || "-",
      harga_beli: produkItem.harga_beli || 0,
      harga_jual: produkItem.harga_pcs || 0,
      stok: produkItem.stok || 0,
      stok_value: (produkItem.stok || 0) * (produkItem.harga_beli || 0),
      qty_terjual: penjualan.qty_terjual,
      total_penjualan: penjualan.total_penjualan,
      transaksi_terakhir: penjualan.transaksi_terakhir,
      hari_sejak_terakhir_jual: hariSejakTerakhirJual,
      status: penjualan.qty_terjual === 0 ? "Belum Pernah Terjual" : 
              hariSejakTerakhirJual > 30 ? "Sangat Jarang Laku" :
              hariSejakTerakhirJual > 7 ? "Jarang Laku" : "Normal",
      keuntungan_total: ((produkItem.harga_pcs || 0) - (produkItem.harga_beli || 0)) * penjualan.qty_terjual,
      last_sold: produkItem.last_sold || "-"
    };
  });
  
  // Filter barang yang jarang laku (belum pernah terjual atau > 30 hari sejak terakhir jual)
  if (filter === "jarang") {
    result = result.filter(item => 
      item.qty_terjual === 0 || item.hari_sejak_terakhir_jual > 30
    );
  } else if (filter === "belum_pernah") {
    result = result.filter(item => item.qty_terjual === 0);
  }
  
  // Urutkan berdasarkan hari sejak terakhir jual (terlama pertama)
  result.sort((a, b) => b.hari_sejak_terakhir_jual - a.hari_sejak_terakhir_jual);
  
  return send(res, 200, {
    data: result,
    summary: {
      total_barang: result.length,
      barang_belum_pernah_terjual: result.filter(item => item.qty_terjual === 0).length,
      barang_jarang_laku: result.filter(item => item.hari_sejak_terakhir_jual > 30).length,
      total_stok_value: result.reduce((sum, item) => sum + item.stok_value, 0),
      periode: periode
    }
  });
}

// =========================
// LAPORAN PEMASUKAN PER SHIFT KASIR - ENDPOINT BARU
// =========================
if (p === "/api/laporan/shift-kasir" && req.method === "GET") {
  const auth = checkAuth(req, ["admin"]);
  if (!auth.authorized) {
    return send(res, 403, { error: auth.error });
  }
  
  const query = url.parse(req.url, true).query;
  const tanggal = query.tanggal || new Date().toLocaleDateString("id-ID");
  const kasir = query.kasir || "all";
  
  const transaksi = readJSON("transaksi.json", []);
  const tutupKasir = readJSON("tutup_kasir.json", []);
  
  // Filter transaksi berdasarkan tanggal dan kasir
  let filteredTransaksi = transaksi.filter(t => t.tanggal === tanggal);
  
  if (kasir !== "all") {
    filteredTransaksi = filteredTransaksi.filter(t => t.kasir === kasir);
  }
  
  // Group transaksi per kasir
  const shiftKasir = {};
  
  filteredTransaksi.forEach(t => {
    const kasirName = t.kasir || "Unknown";
    
    if (!shiftKasir[kasirName]) {
      shiftKasir[kasirName] = {
        kasir: kasirName,
        total_transaksi: 0,
        total_pendapatan: 0,
        tunai: 0,
        non_tunai: 0,
        diskon_total: 0,
        transaksi_detail: []
      };
    }
    
    shiftKasir[kasirName].total_transaksi += 1;
    shiftKasir[kasirName].total_pendapatan += (t.total || 0);
    shiftKasir[kasirName].diskon_total += (t.diskon || 0);
    
    if (t.jenis === "TUNAI") {
      shiftKasir[kasirName].tunai += (t.total || 0);
    } else {
      shiftKasir[kasirName].non_tunai += (t.total || 0);
    }
    
    // Simpan detail transaksi
    shiftKasir[kasirName].transaksi_detail.push({
      id: t.id,
      jam: t.jam,
      jenis: t.jenis,
      total: t.total,
      diskon: t.diskon || 0,
      subtotal: t.subtotal || t.total,
      customer: t.customer || "-",
      extra: t.extra || {}
    });
  });
  
  // Tambahkan data tutup kasir jika ada
  const filteredTutupKasir = tutupKasir.filter(t => {
    const tutupDate = t.tanggal_format || "";
    return tutupDate.includes(tanggal) && 
           (kasir === "all" || t.created_by === kasir);
  });
  
  // Konversi ke array
  let result = Object.values(shiftKasir);
  
  // Tambahkan info tutup kasir
  result = result.map(item => {
    const tutupKasirInfo = filteredTutupKasir.find(t => t.created_by === item.kasir);
    
    return {
      ...item,
      tutup_kasir: tutupKasirInfo ? {
        saldo_awal: tutupKasirInfo.saldo_awal || 0,
        saldo_akhir: tutupKasirInfo.saldo_akhir || 0,
        selisih: tutupKasirInfo.selisih || 0,
        jam_tutup: tutupKasirInfo.jam_format || "-",
        catatan: tutupKasirInfo.catatan || "-"
      } : null,
      rata_transaksi: item.total_transaksi > 0 ? item.total_pendapatan / item.total_transaksi : 0
    };
  });
  
  return send(res, 200, {
    data: result,
    summary: {
      tanggal: tanggal,
      total_kasir: result.length,
      total_transaksi: result.reduce((sum, item) => sum + item.total_transaksi, 0),
      total_pendapatan: result.reduce((sum, item) => sum + item.total_pendapatan, 0),
      total_tunai: result.reduce((sum, item) => sum + item.tunai, 0),
      total_non_tunai: result.reduce((sum, item) => sum + item.non_tunai, 0),
      total_diskon: result.reduce((sum, item) => sum + item.diskon_total, 0),
      kasir_dengan_tutup_kasir: result.filter(item => item.tutup_kasir).length
    }
  });
}

// =========================
// LAPORAN PEMBELIAN BARANG (MANUAL) - ENDPOINT BARU
// =========================
if (p === "/api/laporan/pembelian" && req.method === "GET") {
  const auth = checkAuth(req, ["admin"]);
  if (!auth.authorized) {
    return send(res, 403, { error: auth.error });
  }
  
  return send(res, 200, readJSON("pembelian.json", []));
}

if (p === "/api/laporan/pembelian" && req.method === "POST") {
  const auth = checkAuth(req, ["admin"]);
  if (!auth.authorized) {
    return send(res, 403, { error: auth.error });
  }
  
  const data = await body(req);
  const pembelian = readJSON("pembelian.json", []);
  
  const newPembelian = {
    ...data,
    id: Date.now(),
    created_at: new Date().toISOString(),
    created_by: auth.user.username,
    updated_at: new Date().toISOString()
  };
  
  pembelian.push(newPembelian);
  writeJSON("pembelian.json", pembelian);
  
  // Update stok produk jika ada
  if (data.items && Array.isArray(data.items)) {
    const produk = readJSON("produk.json", []);
    
    data.items.forEach(item => {
      const produkIndex = produk.findIndex(p => p.barcode === item.barcode);
      if (produkIndex !== -1) {
        produk[produkIndex].stok = (produk[produkIndex].stok || 0) + (item.qty || 0);
        produk[produkIndex].harga_beli = item.harga_beli || produk[produkIndex].harga_beli;
        produk[produkIndex].updated_at = new Date().toISOString();
      } else {
        // Jika produk belum ada, tambahkan baru
        produk.push({
          id: Date.now(),
          barcode: item.barcode,
          nama: item.nama || `Produk ${item.barcode}`,
          kategori: item.kategori || "Lainnya",
          harga_beli: item.harga_beli || 0,
          harga_pcs: item.harga_jual || item.harga_beli * 1.3, // Markup 30%
          stok: item.qty || 0,
          created_at: new Date().toISOString(),
          created_by: auth.user.username
        });
      }
    });
    
    writeJSON("produk.json", produk);
  }
  
  return send(res, 200, { 
    success: true, 
    message: "Data pembelian berhasil disimpan" 
  });
}

if (p === "/api/laporan/pembelian/delete" && req.method === "POST") {
  const auth = checkAuth(req, ["admin"]);
  if (!auth.authorized) {
    return send(res, 403, { error: auth.error });
  }
  
  const { id } = await body(req);
  const pembelian = readJSON("pembelian.json", []);
  const filtered = pembelian.filter(p => p.id != id);
  
  writeJSON("pembelian.json", filtered);
  return send(res, 200, { 
    success: true, 
    message: "Data pembelian berhasil dihapus" 
  });
}

// =========================
// LAPORAN RETURAN BARANG (MANUAL) - ENDPOINT BARU
// =========================
if (p === "/api/laporan/returan" && req.method === "GET") {
  const auth = checkAuth(req, ["admin"]);
  if (!auth.authorized) {
    return send(res, 403, { error: auth.error });
  }
  
  return send(res, 200, readJSON("returan.json", []));
}

if (p === "/api/laporan/returan" && req.method === "POST") {
  const auth = checkAuth(req, ["admin"]);
  if (!auth.authorized) {
    return send(res, 403, { error: auth.error });
  }
  
  const data = await body(req);
  const returan = readJSON("returan.json", []);
  
  const newReturan = {
    ...data,
    id: Date.now(),
    created_at: new Date().toISOString(),
    created_by: auth.user.username,
    updated_at: new Date().toISOString()
  };
  
  returan.push(newReturan);
  writeJSON("returan.json", returan);
  
  // Update stok produk jika ada
  if (data.items && Array.isArray(data.items)) {
    const produk = readJSON("produk.json", []);
    
    data.items.forEach(item => {
      const produkIndex = produk.findIndex(p => p.barcode === item.barcode);
      if (produkIndex !== -1) {
        if (data.jenis === "return_to_supplier") {
          // Return ke supplier: kurangi stok
          produk[produkIndex].stok = Math.max(0, (produk[produkIndex].stok || 0) - (item.qty || 0));
        } else if (data.jenis === "return_from_customer") {
          // Return dari customer: tambah stok
          produk[produkIndex].stok = (produk[produkIndex].stok || 0) + (item.qty || 0);
        }
        produk[produkIndex].updated_at = new Date().toISOString();
      }
    });
    
    writeJSON("produk.json", produk);
  }
  
  return send(res, 200, { 
    success: true, 
    message: "Data returan berhasil disimpan" 
  });
}

if (p === "/api/laporan/returan/delete" && req.method === "POST") {
  const auth = checkAuth(req, ["admin"]);
  if (!auth.authorized) {
    return send(res, 403, { error: auth.error });
  }
  
  const { id } = await body(req);
  const returan = readJSON("returan.json", []);
  const filtered = returan.filter(r => r.id != id);
  
  writeJSON("returan.json", filtered);
  return send(res, 200, { 
    success: true, 
    message: "Data returan berhasil dihapus" 
  });
}

// =========================
// TEMPLATE LABEL - DIPERBAIKI SESUAI SCREENSHOT
// =========================
if (p === "/api/label/templates" && req.method === "GET") {
  const auth = checkAuth(req, ["admin", "kasir"]);
  if (!auth.authorized) {
    return send(res, 403, { error: auth.error });
  }
  
  // Baca template dari file, jika tidak ada buat template berdasarkan screenshot
  let templates = readJSON("label_templates.json", []);
  
  // Jika kosong, buat template sesuai screenshot
  if (templates.length === 0) {
    templates = [
      {
        id: 1,
        name: "Normal",
        html: `<div class="label-normal">
  <div class="product-name">{{nama}}</div>
  <div class="product-desc">{{kategori}}</div>
  <div class="price-select">Select</div>
  <div class="price-main">{{harga_format}}</div>
  <div class="barcode-info">
    <div>Code: <span class="barcode">{{barcode}}</span></div>
    <div>100 g = 200</div>
  </div>
  <div class="price-unit">Price per 1 pc.</div>
  <div class="country">Great Britain</div>
  <div class="company">Name of your company</div>
</div>`,
        css: `.label-normal {
  width: 5.5cm;
  height: 3.5cm;
  padding: 8px;
  font-family: Arial, sans-serif;
  position: relative;
  overflow: hidden;
  box-sizing: border-box;
  page-break-inside: avoid;
  border: 1px solid #ddd;
  background: white;
}
.product-name {
  font-size: 14px;
  font-weight: bold;
  color: #000;
  margin-bottom: 2px;
  line-height: 1.2;
  max-height: 32px;
  overflow: hidden;
}
.product-desc {
  font-size: 10px;
  color: #666;
  margin-bottom: 8px;
}
.price-select {
  position: absolute;
  top: 10px;
  right: 10px;
  background: #f0f0f0;
  padding: 2px 6px;
  border-radius: 3px;
  font-size: 9px;
  font-weight: bold;
}
.price-main {
  font-size: 24px;
  font-weight: bold;
  color: #000;
  margin: 5px 0;
}
.barcode-info {
  font-size: 9px;
  color: #333;
  margin: 5px 0;
  line-height: 1.3;
}
.barcode {
  font-family: 'Courier New', monospace;
  font-weight: bold;
  letter-spacing: 0.5px;
}
.price-unit {
  font-size: 8px;
  color: #666;
  margin-bottom: 2px;
}
.country {
  font-size: 8px;
  color: #333;
  font-weight: bold;
  margin-bottom: 2px;
}
.company {
  font-size: 9px;
  color: #000;
  font-weight: bold;
}`,
        is_default: true,
        created_at: new Date().toISOString(),
        created_by: "system"
      },
      {
        id: 2,
        name: "Promotional",
        html: `<div class="label-promotional">
  <div class="product-name">{{nama}}</div>
  <div class="product-desc">{{kategori}}</div>
  <div class="promo-tag">-{{persen_diskon}}%</div>
  <div class="price-main">{{harga_format}}</div>
  <div class="barcode-info">
    <div>Code: <span class="barcode">{{barcode}}</span></div>
    <div>100 g = 200</div>
  </div>
  <div class="price-unit">Price per 1 pc.</div>
  <div class="country">Great Britain</div>
  <div class="company">Name of your company</div>
</div>`,
        css: `.label-promotional {
  width: 5.5cm;
  height: 3.5cm;
  padding: 8px;
  font-family: Arial, sans-serif;
  position: relative;
  overflow: hidden;
  box-sizing: border-box;
  page-break-inside: avoid;
  border: 1px solid #ff6b6b;
  background: white;
}
.label-promotional .product-name {
  font-size: 14px;
  font-weight: bold;
  color: #000;
  margin-bottom: 2px;
  line-height: 1.2;
  max-height: 32px;
  overflow: hidden;
}
.label-promotional .product-desc {
  font-size: 10px;
  color: #666;
  margin-bottom: 8px;
}
.label-promotional .promo-tag {
  position: absolute;
  top: 10px;
  right: 10px;
  background: #ff6b6b;
  color: white;
  padding: 2px 8px;
  border-radius: 3px;
  font-size: 12px;
  font-weight: bold;
}
.label-promotional .price-main {
  font-size: 24px;
  font-weight: bold;
  color: #ff6b6b;
  margin: 5px 0;
  text-decoration: line-through;
}
.label-promotional .barcode-info {
  font-size: 9px;
  color: #333;
  margin: 5px 0;
  line-height: 1.3;
}
.label-promotional .barcode {
  font-family: 'Courier New', monospace;
  font-weight: bold;
  letter-spacing: 0.5px;
}
.label-promotional .price-unit {
  font-size: 8px;
  color: #666;
  margin-bottom: 2px;
}
.label-promotional .country {
  font-size: 8px;
  color: #333;
  font-weight: bold;
  margin-bottom: 2px;
}
.label-promotional .company {
  font-size: 9px;
  color: #000;
  font-weight: bold;
}`,
        is_default: false,
        created_at: new Date().toISOString(),
        created_by: "system"
      },
      {
        id: 3,
        name: "Promotional with Background",
        html: `<div class="label-promo-bg">
  <div class="product-name">{{nama}}</div>
  <div class="product-desc">{{kategori}}</div>
  <div class="price-tag">500</div>
  <div class="barcode-info">
    <div>Code: <span class="barcode">{{barcode}}</span></div>
    <div>100 g = 200</div>
  </div>
  <div class="price-unit">Price per 1 pc.</div>
  <div class="country">Great Britain</div>
  <div class="company">Name of your company</div>
</div>`,
        css: `.label-promo-bg {
  width: 5.5cm;
  height: 3.5cm;
  padding: 8px;
  font-family: Arial, sans-serif;
  position: relative;
  overflow: hidden;
  box-sizing: border-box;
  page-break-inside: avoid;
  border: 2px solid #ff6b6b;
  background: linear-gradient(135deg, #fff5f5 0%, #ffe5e5 100%);
}
.label-promo-bg .product-name {
  font-size: 14px;
  font-weight: bold;
  color: #000;
  margin-bottom: 2px;
  line-height: 1.2;
  max-height: 32px;
  overflow: hidden;
}
.label-promo-bg .product-desc {
  font-size: 10px;
  color: #666;
  margin-bottom: 8px;
}
.label-promo-bg .price-tag {
  position: absolute;
  top: 10px;
  right: 10px;
  background: #ff6b6b;
  color: white;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
  font-weight: bold;
}
.label-promo-bg .barcode-info {
  font-size: 9px;
  color: #333;
  margin: 5px 0;
  line-height: 1.3;
}
.label-promo-bg .barcode {
  font-family: 'Courier New', monospace;
  font-weight: bold;
  letter-spacing: 0.5px;
}
.label-promo-bg .price-unit {
  font-size: 8px;
  color: #666;
  margin-bottom: 2px;
}
.label-promo-bg .country {
  font-size: 8px;
  color: #333;
  font-weight: bold;
  margin-bottom: 2px;
}
.label-promo-bg .company {
  font-size: 9px;
  color: #000;
  font-weight: bold;
}`,
        is_default: false,
        created_at: new Date().toISOString(),
        created_by: "system"
      },
      {
        id: 4,
        name: "Discount",
        html: `<div class="label-discount">
  <div class="product-name">{{nama}}</div>
  <div class="product-desc">{{kategori}}</div>
  <div class="discount-header">Discount</div>
  <div class="discount-percent">{{persen_diskon}}%</div>
  <div class="barcode-info">
    <div>Code: <span class="barcode">{{barcode}}</span></div>
    <div>100 g = 200</div>
  </div>
  <div class="price-unit">Price per 1 pc.</div>
  <div class="country">Great Britain</div>
  <div class="company">Name of your company</div>
</div>`,
        css: `.label-discount {
  width: 5.5cm;
  height: 3.5cm;
  padding: 8px;
  font-family: Arial, sans-serif;
  position: relative;
  overflow: hidden;
  box-sizing: border-box;
  page-break-inside: avoid;
  border: 2px solid #e74c3c;
  background: white;
}
.label-discount .product-name {
  font-size: 14px;
  font-weight: bold;
  color: #000;
  margin-bottom: 2px;
  line-height: 1.2;
  max-height: 32px;
  overflow: hidden;
}
.label-discount .product-desc {
  font-size: 10px;
  color: #666;
  margin-bottom: 8px;
}
.label-discount .discount-header {
  position: absolute;
  top: 10px;
  left: 10px;
  background: #e74c3c;
  color: white;
  padding: 2px 6px;
  border-radius: 3px;
  font-size: 10px;
  font-weight: bold;
}
.label-discount .discount-percent {
  position: absolute;
  top: 10px;
  right: 10px;
  font-size: 24px;
  font-weight: bold;
  color: #e74c3c;
}
.label-discount .barcode-info {
  font-size: 9px;
  color: #333;
  margin: 5px 0;
  line-height: 1.3;
}
.label-discount .barcode {
  font-family: 'Courier New', monospace;
  font-weight: bold;
  letter-spacing: 0.5px;
}
.label-discount .price-unit {
  font-size: 8px;
  color: #666;
  margin-bottom: 2px;
}
.label-discount .country {
  font-size: 8px;
  color: #333;
  font-weight: bold;
  margin-bottom: 2px;
}
.label-discount .company {
  font-size: 9px;
  color: #000;
  font-weight: bold;
}`,
        is_default: false,
        created_at: new Date().toISOString(),
        created_by: "system"
      }
    ];
    
    writeJSON("label_templates.json", templates);
  }
  
  console.log(`✅ Mengirim ${templates.length} template sesuai screenshot ke frontend`);
  return send(res, 200, templates);
}

// =========================
// SIMPAN TEMPLATE BARU
// =========================
if (p === "/api/label/templates/save" && req.method === "POST") {
  const auth = checkAuth(req, ["admin"]);
  if (!auth.authorized) {
    return send(res, 403, { error: auth.error });
  }
  
  const data = await body(req);
  const templates = readJSON("label_templates.json", []);
  
  // Generate ID baru
  const newId = templates.length > 0 ? Math.max(...templates.map(t => t.id)) + 1 : 1;
  
  const newTemplate = {
    id: newId,
    name: data.name,
    html: data.html,
    css: data.css || "",
    is_default: false,
    created_at: new Date().toISOString(),
    created_by: auth.user.username,
    updated_at: new Date().toISOString()
  };
  
  templates.push(newTemplate);
  writeJSON("label_templates.json", templates);
  
  console.log(`✅ Template "${data.name}" disimpan dengan ID ${newId}`);
  
  return send(res, 200, {
    success: true,
    id: newId,
    message: "Template berhasil disimpan"
  });
}

// =========================
// UPDATE TEMPLATE
// =========================
if (p.startsWith("/api/label/templates/update/") && req.method === "PUT") {
  const auth = checkAuth(req, ["admin"]);
  if (!auth.authorized) {
    return send(res, 403, { error: auth.error });
  }
  
  const templateId = parseInt(p.split('/').pop());
  const data = await body(req);
  const templates = readJSON("label_templates.json", []);
  
  const index = templates.findIndex(t => t.id === templateId);
  if (index === -1) {
    return send(res, 404, { success: false, error: "Template tidak ditemukan" });
  }
  
  templates[index] = {
    ...templates[index],
    name: data.name,
    html: data.html,
    css: data.css || "",
    updated_at: new Date().toISOString(),
    updated_by: auth.user.username
  };
  
  writeJSON("label_templates.json", templates);
  
  console.log(`✅ Template ID ${templateId} diperbarui`);
  
  return send(res, 200, {
    success: true,
    message: "Template berhasil diperbarui"
  });
}

// =========================
// HAPUS TEMPLATE
// =========================
if (p.startsWith("/api/label/templates/delete/") && req.method === "DELETE") {
  const auth = checkAuth(req, ["admin"]);
  if (!auth.authorized) {
    return send(res, 403, { error: auth.error });
  }
  
  const templateId = parseInt(p.split('/').pop());
  let templates = readJSON("label_templates.json", []);
  
  // Cek apakah template default
  const template = templates.find(t => t.id === templateId);
  if (template && template.is_default) {
    return send(res, 400, { success: false, error: "Tidak dapat menghapus template default" });
  }
  
  // Filter template
  templates = templates.filter(t => t.id !== templateId);
  writeJSON("label_templates.json", templates);
  
  console.log(`✅ Template ID ${templateId} dihapus`);
  
  return send(res, 200, {
    success: true,
    message: "Template berhasil dihapus"
  });
}

// =========================
// TEMPLATE LABEL - DIPERBAIKI DENGAN BARCODE
// =========================
if (p === "/api/label/templates" && req.method === "GET") {
  const auth = checkAuth(req, ["admin", "kasir"]);
  if (!auth.authorized) {
    return send(res, 403, { error: auth.error });
  }
  
  // Baca template dari file, jika tidak ada buat template dengan barcode
  let templates = readJSON("label_templates.json", []);
  
  // Jika kosong, buat template dengan barcode
  if (templates.length === 0) {
    templates = [
      {
        id: 1,
        name: "Normal",
        html: `<div class="label-normal">
  <div class="product-name">{{nama}}</div>
  <div class="product-desc">{{kategori}}</div>
  <div class="price-select">Select</div>
  <div class="price-main">{{harga_format}}</div>
  <div class="barcode-container">
    <div class="barcode-bars">{{barcode}}</div>
    <div class="barcode-number">{{barcode}}</div>
  </div>
  <div class="price-unit">Price per 1 pc.</div>
  <div class="country">Great Britain</div>
  <div class="company">{{company}}</div>
</div>`,
        css: `.label-normal {
  width: 6cm;
  height: 4cm;
  padding: 10px;
  border: 1px solid #ddd;
  border-radius: 5px;
  background: white;
  font-family: Arial, sans-serif;
  position: relative;
  text-align: center;
}
.product-name {
  font-size: 14px;
  font-weight: bold;
  margin-bottom: 5px;
  line-height: 1.2;
  max-height: 32px;
  overflow: hidden;
}
.product-desc {
  font-size: 11px;
  color: #666;
  margin-bottom: 10px;
}
.price-select {
  position: absolute;
  top: 10px;
  right: 10px;
  background: #f0f0f0;
  padding: 2px 8px;
  border-radius: 3px;
  font-size: 10px;
  font-weight: bold;
}
.price-main {
  font-size: 24px;
  font-weight: bold;
  margin: 10px 0;
}
.barcode-container {
  margin: 8px 0;
  text-align: center;
}
.barcode-bars {
  font-family: 'Libre Barcode 128', cursive;
  font-size: 36px;
  line-height: 1;
}
.barcode-number {
  font-family: 'Courier New', monospace;
  font-size: 10px;
  font-weight: bold;
  letter-spacing: 1.5px;
  margin-top: 2px;
}
.price-unit {
  font-size: 9px;
  color: #666;
}
.country {
  font-size: 9px;
  font-weight: bold;
  margin-top: 3px;
}
.company {
  font-size: 10px;
  color: #333;
  margin-top: 2px;
}`,
        is_default: true,
        created_at: new Date().toISOString(),
        created_by: "system"
      },
      {
        id: 2,
        name: "Promotional",
        html: `<div class="label-promotional">
  <div class="product-name">{{nama}}</div>
  <div class="product-desc">{{kategori}}</div>
  <div class="promo-tag">-{{persen_diskon}}%</div>
  <div class="price-old">{{harga_lama}}</div>
  <div class="price-new">{{harga_format}}</div>
  <div class="barcode-container">
    <div class="barcode-bars">{{barcode}}</div>
    <div class="barcode-number">{{barcode}}</div>
  </div>
  <div class="price-unit">Price per 1 pc.</div>
  <div class="country">Great Britain</div>
  <div class="company">{{company}}</div>
</div>`,
        css: `.label-promotional {
  width: 6cm;
  height: 4cm;
  padding: 10px;
  border: 1px solid #ff6b6b;
  border-radius: 5px;
  background: white;
  font-family: Arial, sans-serif;
  position: relative;
  text-align: center;
}
.label-promotional .product-name {
  font-size: 14px;
  font-weight: bold;
  margin-bottom: 5px;
  line-height: 1.2;
  max-height: 32px;
  overflow: hidden;
}
.label-promotional .product-desc {
  font-size: 11px;
  color: #666;
  margin-bottom: 10px;
}
.label-promotional .promo-tag {
  position: absolute;
  top: 10px;
  right: 10px;
  background: #ff6b6b;
  color: white;
  padding: 2px 8px;
  border-radius: 3px;
  font-size: 12px;
  font-weight: bold;
}
.label-promotional .price-old {
  font-size: 14px;
  text-decoration: line-through;
  color: #999;
  margin-bottom: 2px;
}
.label-promotional .price-new {
  font-size: 24px;
  font-weight: bold;
  color: #ff6b6b;
  margin: 5px 0 10px 0;
}
.label-promotional .barcode-container {
  margin: 5px 0;
  text-align: center;
}
.label-promotional .barcode-bars {
  font-family: 'Libre Barcode 128', cursive;
  font-size: 30px;
  line-height: 1;
}
.label-promotional .barcode-number {
  font-family: 'Courier New', monospace;
  font-size: 9px;
  font-weight: bold;
  letter-spacing: 1.5px;
  margin-top: 2px;
}
.label-promotional .price-unit {
  font-size: 9px;
  color: #666;
}
.label-promotional .country {
  font-size: 9px;
  font-weight: bold;
  margin-top: 3px;
}
.label-promotional .company {
  font-size: 10px;
  color: #333;
  margin-top: 2px;
}`,
        is_default: false,
        created_at: new Date().toISOString(),
        created_by: "system"
      },
      {
        id: 3,
        name: "Promo Background",
        html: `<div class="label-promo-bg">
  <div class="product-name">{{nama}}</div>
  <div class="product-desc">{{kategori}}</div>
  <div class="price-tag">500</div>
  <div class="barcode-container">
    <div class="barcode-bars">{{barcode}}</div>
    <div class="barcode-number">{{barcode}}</div>
  </div>
  <div class="price-unit">Price per 1 pc.</div>
  <div class="country">Great Britain</div>
  <div class="company">{{company}}</div>
</div>`,
        css: `.label-promo-bg {
  width: 6cm;
  height: 4cm;
  padding: 10px;
  border: 2px solid #ff6b6b;
  border-radius: 5px;
  background: linear-gradient(135deg, #fff5f5 0%, #ffe5e5 100%);
  font-family: Arial, sans-serif;
  position: relative;
  text-align: center;
}
.label-promo-bg .product-name {
  font-size: 14px;
  font-weight: bold;
  margin-bottom: 5px;
  line-height: 1.2;
  max-height: 32px;
  overflow: hidden;
}
.label-promo-bg .product-desc {
  font-size: 11px;
  color: #666;
  margin-bottom: 10px;
}
.label-promo-bg .price-tag {
  position: absolute;
  top: 10px;
  right: 10px;
  background: #ff6b6b;
  color: white;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
  font-weight: bold;
}
.label-promo-bg .barcode-container {
  margin: 5px 0;
  text-align: center;
}
.label-promo-bg .barcode-bars {
  font-family: 'Libre Barcode 128', cursive;
  font-size: 30px;
  line-height: 1;
}
.label-promo-bg .barcode-number {
  font-family: 'Courier New', monospace;
  font-size: 9px;
  font-weight: bold;
  letter-spacing: 1.5px;
  margin-top: 2px;
}
.label-promo-bg .price-unit {
  font-size: 9px;
  color: #666;
}
.label-promo-bg .country {
  font-size: 9px;
  font-weight: bold;
  margin-top: 3px;
}
.label-promo-bg .company {
  font-size: 10px;
  color: #333;
  margin-top: 2px;
}`,
        is_default: false,
        created_at: new Date().toISOString(),
        created_by: "system"
      },
      {
        id: 4,
        name: "Discount",
        html: `<div class="label-discount">
  <div class="product-name">{{nama}}</div>
  <div class="product-desc">{{kategori}}</div>
  <div class="discount-header">Discount</div>
  <div class="discount-percent">{{persen_diskon}}%</div>
  <div class="barcode-container">
    <div class="barcode-bars">{{barcode}}</div>
    <div class="barcode-number">{{barcode}}</div>
  </div>
  <div class="price-unit">Price per 1 pc.</div>
  <div class="country">Great Britain</div>
  <div class="company">{{company}}</div>
</div>`,
        css: `.label-discount {
  width: 6cm;
  height: 4cm;
  padding: 10px;
  border: 2px solid #e74c3c;
  border-radius: 5px;
  background: white;
  font-family: Arial, sans-serif;
  position: relative;
  text-align: center;
}
.label-discount .product-name {
  font-size: 14px;
  font-weight: bold;
  margin-bottom: 5px;
  line-height: 1.2;
  max-height: 32px;
  overflow: hidden;
}
.label-discount .product-desc {
  font-size: 11px;
  color: #666;
  margin-bottom: 10px;
}
.label-discount .discount-header {
  position: absolute;
  top: 10px;
  left: 10px;
  background: #e74c3c;
  color: white;
  padding: 2px 6px;
  border-radius: 3px;
  font-size: 10px;
  font-weight: bold;
}
.label-discount .discount-percent {
  position: absolute;
  top: 10px;
  right: 10px;
  font-size: 24px;
  font-weight: bold;
  color: #e74c3c;
}
.label-discount .barcode-container {
  margin: 5px 0;
  text-align: center;
}
.label-discount .barcode-bars {
  font-family: 'Libre Barcode 128', cursive;
  font-size: 30px;
  line-height: 1;
}
.label-discount .barcode-number {
  font-family: 'Courier New', monospace;
  font-size: 9px;
  font-weight: bold;
  letter-spacing: 1.5px;
  margin-top: 2px;
}
.label-discount .price-unit {
  font-size: 9px;
  color: #666;
}
.label-discount .country {
  font-size: 9px;
  font-weight: bold;
  margin-top: 3px;
}
.label-discount .company {
  font-size: 10px;
  color: #333;
  margin-top: 2px;
}`,
        is_default: false,
        created_at: new Date().toISOString(),
        created_by: "system"
      }
    ];
    
    writeJSON("label_templates.json", templates);
  }
  
  console.log(`✅ Mengirim ${templates.length} template dengan barcode ke frontend`);
  return send(res, 200, templates);
}

// =========================
// SIMPAN TEMPLATE BARU
// =========================
if (p === "/api/label/templates/save" && req.method === "POST") {
  const auth = checkAuth(req, ["admin"]);
  if (!auth.authorized) {
    return send(res, 403, { error: auth.error });
  }
  
  const data = await body(req);
  const templates = readJSON("label_templates.json", []);
  
  // Generate ID baru
  const newId = templates.length > 0 ? Math.max(...templates.map(t => t.id)) + 1 : 1;
  
  const newTemplate = {
    id: newId,
    name: data.name,
    html: data.html,
    css: data.css || "",
    is_default: false,
    created_at: new Date().toISOString(),
    created_by: auth.user.username,
    updated_at: new Date().toISOString()
  };
  
  templates.push(newTemplate);
  writeJSON("label_templates.json", templates);
  
  console.log(`✅ Template "${data.name}" disimpan dengan ID ${newId}`);
  
  return send(res, 200, {
    success: true,
    id: newId,
    message: "Template berhasil disimpan"
  });
}

// =========================
// UPDATE TEMPLATE
// =========================
if (p.startsWith("/api/label/templates/update/") && req.method === "PUT") {
  const auth = checkAuth(req, ["admin"]);
  if (!auth.authorized) {
    return send(res, 403, { error: auth.error });
  }
  
  const templateId = parseInt(p.split('/').pop());
  const data = await body(req);
  const templates = readJSON("label_templates.json", []);
  
  const index = templates.findIndex(t => t.id === templateId);
  if (index === -1) {
    return send(res, 404, { success: false, error: "Template tidak ditemukan" });
  }
  
  templates[index] = {
    ...templates[index],
    name: data.name,
    html: data.html,
    css: data.css || "",
    updated_at: new Date().toISOString(),
    updated_by: auth.user.username
  };
  
  writeJSON("label_templates.json", templates);
  
  console.log(`✅ Template ID ${templateId} diperbarui`);
  
  return send(res, 200, {
    success: true,
    message: "Template berhasil diperbarui"
  });
}

// =========================
// HAPUS TEMPLATE
// =========================
if (p.startsWith("/api/label/templates/delete/") && req.method === "DELETE") {
  const auth = checkAuth(req, ["admin"]);
  if (!auth.authorized) {
    return send(res, 403, { error: auth.error });
  }
  
  const templateId = parseInt(p.split('/').pop());
  let templates = readJSON("label_templates.json", []);
  
  // Cek apakah template default
  const template = templates.find(t => t.id === templateId);
  if (template && template.is_default) {
    return send(res, 400, { success: false, error: "Tidak dapat menghapus template default" });
  }
  
  // Filter template
  templates = templates.filter(t => t.id !== templateId);
  writeJSON("label_templates.json", templates);
  
  console.log(`✅ Template ID ${templateId} dihapus`);
  
  return send(res, 200, {
    success: true,
    message: "Template berhasil dihapus"
  });
}

// =========================
// API CETAK LABEL - DIPERBAIKI DENGAN BARCODE
// =========================
if (p === "/api/label/cetak" && req.method === "POST") {
  const auth = checkAuth(req, ["admin", "kasir"]);
  if (!auth.authorized) {
    return send(res, 401, { error: auth.error });
  }
  
  const data = await body(req);
  const { produk, templateId, jumlah } = data;
  
  // Baca template dari file
  const templates = readJSON("label_templates.json", []);
  
  // Cari template berdasarkan ID
  let template = templates.find(t => t.id == templateId);
  
  // Jika template tidak ditemukan, gunakan default
  if (!template) {
    template = templates.find(t => t.is_default) || templates[0];
  }
  
  if (!template) {
    return send(res, 404, { 
      success: false, 
      error: "Template tidak ditemukan" 
    });
  }
  
  // Format tanggal
  const now = new Date();
  const tanggalCetak = now.toLocaleDateString('id-ID', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  });
  
  // Fungsi untuk generate barcode dengan font khusus
  function generateBarcodeHTML(barcodeText) {
    return `<div class="barcode-container">
      <div class="barcode-bars">${barcodeText}</div>
      <div class="barcode-number">${barcodeText}</div>
    </div>`;
  }
  
  // Generate label untuk setiap produk
  const labels = produk.map(produkItem => {
    // Format harga
    const hargaPcs = new Intl.NumberFormat('id-ID').format(produkItem.harga_pcs || 0);
    const hargaFormat = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 0
    }).format(produkItem.harga_pcs || 0);
    
    // Cek apakah produk ini ada di promo aktif
    let promoItem = null;
    let hargaLama = 0;
    let persenDiskon = 0;
    
    // Cari promo aktif untuk produk ini
    const promos = readJSON("promo.json", []);
    const nowDate = new Date();
    
    const promoAktif = promos.filter(p => {
      if (p.status !== "AKTIF") return false;
      
      const mulai = new Date(p.tgl_mulai);
      const selesai = new Date(p.tgl_selesai);
      return nowDate >= mulai && nowDate <= selesai;
    });
    
    if (promoAktif.length > 0) {
      // Cari promo berdasarkan barcode produk
      for (const promo of promoAktif) {
        if (promo.tipe === "ITEM" && promo.target === produkItem.barcode) {
          promoItem = promo;
          break;
        } else if (promo.tipe === "CATEGORY" && promo.target === produkItem.kategori) {
          promoItem = promo;
          break;
        }
      }
    }
    
    // Jika ada promo, hitung harga lama dan persen diskon
    if (promoItem) {
      if (promoItem.diskon_tipe === "PERCENT") {
        persenDiskon = promoItem.diskon_nilai || 0;
        hargaLama = Math.round(produkItem.harga_pcs / (1 - persenDiskon / 100));
      } else if (promoItem.diskon_tipe === "FIXED") {
        hargaLama = produkItem.harga_pcs + (promoItem.diskon_nilai || 0);
        persenDiskon = Math.round(((hargaLama - produkItem.harga_pcs) / hargaLama) * 100);
      }
    } else {
      // Default diskon 20% jika tidak ada promo
      persenDiskon = 20;
      hargaLama = Math.round(produkItem.harga_pcs / 0.8); // Reverse calculate dari 20% diskon
    }
    
    const hargaLamaFormat = new Intl.NumberFormat('id-ID').format(hargaLama);
    
    // Data untuk template
    const templateData = {
      nama: produkItem.nama || 'Name of your product',
      barcode: produkItem.barcode || '1234567890',
      harga_pcs: hargaPcs,
      harga_format: hargaFormat.replace(/,/g, ' '), // Format dengan spasi
      harga_lama: hargaLamaFormat,
      persen_diskon: persenDiskon,
      kategori: produkItem.kategori || 'Description of your product',
      stok: produkItem.stok || 0,
      tanggal_cetak: tanggalCetak,
      company: "Name of your company"
    };
    
    console.log('Data template untuk produk:', produkItem.nama, templateData);
    
    // Replace variables in HTML template
    let processedHtml = template.html;
    Object.keys(templateData).forEach(key => {
      const pattern = new RegExp(`{{${key}}}`, 'g');
      processedHtml = processedHtml.replace(pattern, templateData[key]);
    });
    
    // Tambahkan CSS untuk barcode jika belum ada di template
    let finalCss = template.css || "";
    if (!finalCss.includes('.barcode-bars')) {
      finalCss += `
    .barcode-bars {
    font-family: 'Libre Barcode 128', cursive;
    font-size: 36px;
    line-height: 1;
}
    .barcode-number {
    font-family: 'Courier New', monospace;
    font-size: 10px;
    font-weight: bold;
    letter-spacing: 1.5px;
    margin-top: 2px;
}`;
    }
    
    return {
      html: processedHtml,
      css: finalCss,
      produk: produkItem,
      template: template.name,
      promo: promoItem ? {
        kode: promoItem.kode,
        nama: promoItem.nama,
        diskon: persenDiskon
      } : null
    };
  });
  
  return send(res, 200, {
    success: true,
    labels: labels,
    template: template.name,
    jumlah_label: labels.length * (jumlah || 1),
    tanggal_cetak: tanggalCetak
  });
}
  // =========================
  // RESET DATA (HANYA UNTUK DEVELOPMENT) - DITAMBAHKAN PROMO.JSON DI SINI
  // =========================
  if (p === "/api/dev/reset" && req.method === "POST") {
    // Hanya izinkan dari localhost untuk development
    const remoteAddress = req.socket.remoteAddress;
    if (!remoteAddress.includes("127.0.0.1") && !remoteAddress.includes("::1")) {
      return send(res, 403, { error: "Forbidden" });
    }
    
    // Reset semua data ke default
    const defaults = {
      "produk.json": [
        {
          "id": 1001,
          "barcode": "899999901001",
          "nama": "Indomie Goreng",
          "kategori": "Makanan",
          "harga_beli": 2000,
          "harga_pcs": 3000,
          "stok": 50,
          "created_at": new Date().toISOString()
        },
        {
          "id": 1002,
          "barcode": "899999901002",
          "nama": "Aqua 600ml",
          "kategori": "Minuman",
          "harga_beli": 3000,
          "harga_pcs": 5000,
          "stok": 100,
          "created_at": new Date().toISOString()
        }
      ],
      "transaksi.json": [],
      "hold.json": [],
      "member.json": [],
      "users.json": [
        {
          "username": "admin",
          "password": "admin123",
          "role": "admin",
          "created_at": new Date().toISOString()
        },
        {
          "username": "kasir",
          "password": "kasir123",
          "role": "kasir",
          "created_at": new Date().toISOString()
        }
      ],
      "kategori.json": ["Makanan", "Minuman", "Snack", "Rokok", "Lainnya"],
      "supplier.json": [],
      "promo.json": [
        {
          "id": 10001,
          "nama": "Flash Sale Akhir Tahun",
          "kode": "FLASH50",
          "tipe": "ITEM",
          "target": "899999901001",
          "diskon_tipe": "PERCENT",
          "diskon_nilai": 50,
          "maks_diskon": 10000,
          "tgl_mulai": new Date().toISOString().split('T')[0],
          "tgl_selesai": new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
          "status": "AKTIF",
          "created_at": new Date().toISOString(),
          "created_by": "admin"
        },
        {
          "id": 10002,
          "nama": "Diskon Belanja Grosir",
          "kode": "GROSIR25",
          "tipe": "TOTAL",
          "min_belanja": 500000,
          "diskon_tipe": "FIXED",
          "diskon_nilai": 25000,
          "tgl_mulai": new Date().toISOString().split('T')[0],
          "tgl_selesai": new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
          "status": "AKTIF",
          "created_at": new Date().toISOString(),
          "created_by": "admin"
        }
      ],
      "laci_kasir_log.json": [],
      "pole_display_log.json": [],
      "pajak.json": [],
      "kasbon.json": [],
      "selisih.json": [],
      "tempo.json": [],
      "pengeluaran.json": [],
      "tutup_kasir.json": [],
      "poin_history.json": [],
      "pembelian.json": [], // TAMBAHAN UNTUK LAPORAN BARU
      "returan.json": []    // TAMBAHAN UNTUK LAPORAN BARU
    };
    
    Object.entries(defaults).forEach(([file, data]) => {
      writeJSON(file, data);
    });
    
    // Clear sessions
    Object.keys(sessions).forEach(key => delete sessions[key]);
    
    console.log("⚠️  SEMUA DATA TELAH DI-RESET dengan data sample!");
    
    return send(res, 200, { 
      success: true, 
      message: "Semua data telah direset ke default dengan data sample" 
    });
  }

  // =========================
  // BACKUP DATA
  // =========================
  if (p === "/api/backup" && req.method === "GET") {
    const auth = checkAuth(req, ["admin"]);
    if (!auth.authorized) {
      return send(res, 403, { error: auth.error });
    }
    
    const backup = {};
    const files = [
      "produk.json", "transaksi.json", "member.json", 
      "users.json", "kategori.json", "promo.json", "pajak.json",
      "kasbon.json", "selisih.json", "tempo.json",
      "pengeluaran.json", "tutup_kasir.json", "supplier.json",
      "pembelian.json", "returan.json" // TAMBAHAN UNTUK LAPORAN BARU
    ];
    
    files.forEach(file => {
      try {
        backup[file] = readJSON(file, []);
      } catch (e) {
        backup[file] = [];
      }
    });
    
    backup.timestamp = new Date().toISOString();
    backup.total_size = JSON.stringify(backup).length;
    
    return send(res, 200, backup);
  }
// =========================
// LACI KASIR & POLE DISPLAY
// =========================
if (p === "/api/kasir/buka-laci" && req.method === "POST") {
  const auth = checkAuth(req, ["kasir", "admin"]);
  if (!auth.authorized) {
    return send(res, 401, { error: auth.error });
  }
  
  const { duration, port } = await body(req);
  
  console.log(`💰 Laci kasir dibuka oleh ${auth.user.username} (port: ${port || 'default'}, duration: ${duration || 3000}ms)`);
  
  // Simulasikan pembukaan laci kasir
  // DI SINI NANTI ANDA BISA TAMBAHKAN KODE UNTUK KONTROL HARDWARE NYATA
  // Contoh: kode untuk mengirim sinyal ke printer via serial port
  
  try {
    // Simulasi delay untuk buka laci
    await new Promise(resolve => setTimeout(resolve, duration || 3000));
    
    // Log aktivitas
    const laciLog = readJSON("laci_kasir_log.json", []);
    laciLog.push({
      id: Date.now(),
      kasir: auth.user.username,
      waktu: new Date().toISOString(),
      waktu_format: new Date().toLocaleTimeString("id-ID", { hour12: false }),
      duration: duration || 3000,
      port: port || 'default',
      jenis: "buka"
    });
    writeJSON("laci_kasir_log.json", laciLog);
    
    return send(res, 200, { 
      success: true, 
      message: "Laci kasir berhasil terbuka",
      timestamp: new Date().toISOString(),
      duration: duration || 3000
    });
    
  } catch (error) {
    console.error("Error buka laci:", error);
    return send(res, 500, { 
      error: "Gagal membuka laci kasir", 
      message: error.message 
    });
  }
}

if (p === "/api/pole-display/send" && req.method === "POST") {
  const auth = checkAuth(req, ["kasir", "admin"]);
  if (!auth.authorized) {
    return send(res, 401, { error: auth.error });
  }
  
  const { line1, line2, clear } = await body(req);
  
  console.log(`📟 Pole Display - Kasir: ${auth.user.username}`);
  console.log(`   Line 1: ${line1 || ''}`);
  console.log(`   Line 2: ${line2 || ''}`);
  console.log(`   Clear: ${clear ? 'Yes' : 'No'}`);
  
  try {
    // Simpan data pole display untuk logging
    const poleLog = readJSON("pole_display_log.json", []);
    poleLog.push({
      id: Date.now(),
      kasir: auth.user.username,
      waktu: new Date().toISOString(),
      line1: line1 || '',
      line2: line2 || '',
      clear: clear || false,
      timestamp: Date.now()
    });
    
    // Hapus log lama (simpan maksimal 1000 entri)
    if (poleLog.length > 1000) {
      poleLog.splice(0, poleLog.length - 500);
    }
    writeJSON("pole_display_log.json", poleLog);
    
    // DI SINI NANTI ANDA BISA TAMBAHKAN KODE UNTUK MENGIRIM DATA KE POLE DISPLAY EKSTERNAL
    // Contoh: kode untuk komunikasi serial dengan pole display
    
    return send(res, 200, { 
      success: true, 
      message: "Data berhasil dikirim ke pole display",
      data: {
        line1: line1 || '',
        line2: line2 || '',
        clear: clear || false,
        timestamp: new Date().toLocaleTimeString("id-ID", { hour12: false })
      }
    });
    
  } catch (error) {
    console.error("Error pole display:", error);
    return send(res, 500, { 
      error: "Gagal mengirim data ke pole display", 
      message: error.message 
    });
  }
}

if (p === "/api/pole-display/log" && req.method === "GET") {
  const auth = checkAuth(req, ["admin"]);
  if (!auth.authorized) {
    return send(res, 403, { error: auth.error });
  }
  
  try {
    const poleLog = readJSON("pole_display_log.json", []);
    
    // Urutkan dari terbaru ke terlama
    const sortedLog = poleLog.sort((a, b) => b.timestamp - a.timestamp);
    
    return send(res, 200, {
      success: true,
      total: sortedLog.length,
      logs: sortedLog.slice(0, 50) // Hanya ambil 50 log terbaru
    });
    
  } catch (error) {
    console.error("Error get pole display log:", error);
    return send(res, 200, { 
      success: true, 
      total: 0, 
      logs: [] 
    });
  }
}
  return send(res, 404, { error: "API endpoint tidak ditemukan" });
}

// ===== SERVER =====
const server = http.createServer((req, res) => {
  const p = url.parse(req.url).pathname;
  
  // CORS headers
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Allow-Credentials", "true");
  
  if (req.method === "OPTIONS") {
    return send(res, 200, {});
  }
  
  try {
    if (p.startsWith("/api/")) {
      return api(req, res, p);
    }
    
    // Serve static files including promo.html
    if (p === "/promo.html" || p === "/kasir.html" || p === "/login.html" || 
        p === "/dashboard.html" || p === "/produk.html" || p === "/laporan.html" ||
        p === "/user.html" || p === "/supplier.html" || p === "/member.html" ||
        p === "/cetak_label.html") {
      return serveStatic(req, res, p);
    }
    
    if (p === "/" || p === "") {
      return serveStatic(req, res, "/login.html");
    }
    
    if (!serveStatic(req, res, p)) {
      send(res, 404, "File tidak ditemukan", "text/plain");
    }
  } catch (error) {
    console.error("❌ Server error:", error);
    send(res, 500, { 
      error: "Internal Server Error",
      message: error.message,
      stack: process.env.NODE_ENV === "development" ? error.stack : undefined
    });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("🚀 SERVER JALAN di port " + PORT);
  console.log("📁 Data directory: " + DATA);
  console.log("🌐 URL: http://localhost:" + PORT);
  console.log("👤 Default users: admin/admin123, kasir/kasir123");
  console.log("⏰ Session cleanup aktif (setiap 1 jam)");
  console.log("📊 Transaksi Harian endpoint:");
  console.log("   - /api/laporan/harian?periode=30");
  console.log("   - /api/laporan/harian/30 (path variable)");
  console.log("   - /api/laporan/harian/custom?dari=2024-01-01&sampai=2024-01-31");
  console.log("🎁 Promo Management:");
  console.log("   - /api/promo/list (GET)");
  console.log("   - /api/promo/add (POST)");
  console.log("   - /api/promo/cek (POST)");
  console.log("   - /api/promo/update-status (POST)");
  console.log("   - /api/promo/delete (POST)");
  console.log("📦 Supplier Management:");
  console.log("   - /api/supplier/list (GET)");
  console.log("   - /api/supplier/add (POST)");
  console.log("   - /api/supplier/delete (POST)");
  console.log("   - /api/supplier/import (POST)");
  console.log("📊 Laporan Baru:");
  console.log("   - /api/laporan/barang-terlaris (GET) - Barang terlaris");
  console.log("   - /api/laporan/barang-jarang-laku (GET) - Barang jarang laku");
  console.log("   - /api/laporan/shift-kasir (GET) - Pemasukan per shift kasir");
  console.log("   - /api/laporan/pembelian (GET/POST) - Pembelian barang");
  console.log("   - /api/laporan/returan (GET/POST) - Returan barang");
  console.log("📊 Test endpoint: /api/laporan/harian/test");
  console.log("🐛 Debug endpoint: /api/debug/transaksi (admin only)");
});