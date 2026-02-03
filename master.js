// ===== INIT =====
function init(key) {
  if (!localStorage.getItem(key)) {
    localStorage.setItem(key, JSON.stringify([]));
  }
}
init("kategori");
init("produk");

// ===== KATEGORI =====
function tambahKategori() {
  const nama = document.getElementById("namaKategori").value.trim();
  if (!nama) return alert("Nama kategori wajib");

  const data = JSON.parse(localStorage.getItem("kategori"));
  if (data.find(k => k.nama.toLowerCase() === nama.toLowerCase())) {
    return alert("Kategori sudah ada");
  }

  data.push({ id: Date.now(), nama });
  localStorage.setItem("kategori", JSON.stringify(data));
  document.getElementById("namaKategori").value = "";
  tampilKategori();
}

function tampilKategori() {
  const list = document.getElementById("listKategori");
  if (!list) return;

  const data = JSON.parse(localStorage.getItem("kategori"));
  list.innerHTML = "";
  data.forEach((k, i) => {
    list.innerHTML += `
      <tr>
        <td>${i + 1}</td>
        <td>${k.nama}</td>
        <td><button onclick="hapusKategori(${k.id})">Hapus</button></td>
      </tr>
    `;
  });
}

function hapusKategori(id) {
  let data = JSON.parse(localStorage.getItem("kategori"));
  data = data.filter(k => k.id !== id);
  localStorage.setItem("kategori", JSON.stringify(data));
  tampilKategori();
  loadKategoriSelect();
}

// ===== LOAD KATEGORI KE SELECT =====
function loadKategoriSelect() {
  const select = document.getElementById("kategori");
  if (!select) return;

  const data = JSON.parse(localStorage.getItem("kategori"));
  select.innerHTML = `<option value="">-- Pilih Kategori --</option>`;
  data.forEach(k => {
    const opt = document.createElement("option");
    opt.value = k.id;
    opt.textContent = k.nama;
    select.appendChild(opt);
  });
}

// ===== PRODUK =====
function tambahProduk() {
  const kategori_id = document.getElementById("kategori").value;
  const barcode = document.getElementById("barcode").value.trim();
  const nama = document.getElementById("nama").value.trim();
  const harga_beli = Number(document.getElementById("harga_beli").value);
  const harga_pcs = Number(document.getElementById("harga_pcs").value);
  const harga_renceng = Number(document.getElementById("harga_renceng").value);
  const harga_box = Number(document.getElementById("harga_box").value);
  const stok = Number(document.getElementById("stok").value);

  if (!kategori_id || !barcode || !nama) {
    return alert("Kategori, barcode, dan nama wajib");
  }

  const produk = JSON.parse(localStorage.getItem("produk"));
  if (produk.find(p => p.barcode === barcode)) {
    return alert("Barcode sudah terdaftar");
  }

  const kategori = JSON.parse(localStorage.getItem("kategori"))
    .find(k => k.id == kategori_id);

  produk.push({
    barcode,
    nama,
    kategori_id,
    kategori_nama: kategori.nama,
    harga_beli,
    harga_pcs,
    harga_renceng,
    harga_box,
    stok
  });

  localStorage.setItem("produk", JSON.stringify(produk));
  clearForm();
  tampilProduk();
}

function tampilProduk() {
  const list = document.getElementById("listProduk");
  if (!list) return;

  const data = JSON.parse(localStorage.getItem("produk"));
  list.innerHTML = "";
  data.forEach((p, i) => {
    list.innerHTML += `
      <tr>
        <td>${p.barcode}</td>
        <td>${p.nama}</td>
        <td>${p.kategori_nama}</td>
        <td>${p.harga_beli}</td>
        <td>${p.harga_pcs}</td>
        <td>${p.harga_renceng}</td>
        <td>${p.harga_box}</td>
        <td>${p.stok}</td>
        <td><button onclick="hapusProduk(${i})">Hapus</button></td>
      </tr>
    `;
  });
}

function hapusProduk(i) {
  const data = JSON.parse(localStorage.getItem("produk"));
  data.splice(i, 1);
  localStorage.setItem("produk", JSON.stringify(data));
  tampilProduk();
}

function clearForm() {
  ["barcode","nama","harga_beli","harga_pcs","harga_renceng","harga_box","stok"]
    .forEach(id => document.getElementById(id).value = "");
  document.getElementById("kategori").value = "";
}

// ===== INIT LOAD =====
tampilKategori();
tampilProduk();
loadKategoriSelect();
