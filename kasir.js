// ================= DOM ELEMENTS =================
const cartList = document.getElementById("cartList");
const totalItemEl = document.getElementById("totalItem");
const grandTotalEl = document.getElementById("grandTotal");
const uangDiterima = document.getElementById("uangDiterima");
const kembalian = document.getElementById("kembalian");

const barcode = document.getElementById("barcode");
const btnTambah = document.getElementById("btnTambah");

const btnF1 = document.getElementById("btnF1");
const btnF2 = document.getElementById("btnF2");
const btnF3 = document.getElementById("btnF3");
const btnF4 = document.getElementById("btnF4");
const btnTutupKasir = document.getElementById("btnTutupKasir");

const modal = document.getElementById("modal");
const btnBatal = document.getElementById("btnBatal");
const btnKonfirmasi = document.getElementById("btnKonfirmasi");
const metode = document.getElementById("metode");
const bankGroup = document.getElementById("bankGroup");
const bank = document.getElementById("bank");
const ref = document.getElementById("ref");

const tanggal = document.getElementById("tanggal");
const jam = document.getElementById("jam");
const namaKasir = document.getElementById("namaKasir");

// ================= STATE =================
let cart = [];
let holdIdAktif = null;
let shiftId = null;
let user = JSON.parse(localStorage.getItem("user_login") || "{}");

// ================= INIT HEADER =================
(function(){
  const d = new Date();
  tanggal.textContent = d.toLocaleDateString("id-ID");
  setInterval(()=>jam.textContent=new Date().toLocaleTimeString("id-ID"),1000);
  namaKasir.textContent = `Kasir: ${user.username || "-"}`;
})();

// ================= RENDER CART =================
function renderCart(){
  cartList.innerHTML = "";

  let totalItem = 0;
  let grandTotal = 0;

  cart.forEach((p,i)=>{
    totalItem += p.qty;
    grandTotal += p.qty * p.harga;

    cartList.innerHTML += `
      <div class="cart-row">
        <div>${p.nama}</div>
        <div>
          <button onclick="ubahQty(${i},-1)">-</button>
          <input 
            type="number"
            min="0"
            value="${p.qty}"
            style="width:60px;text-align:center"
            onkeydown="if(event.key==='Enter')this.blur()"
            onchange="setQty(${i}, this.value)"
          />
          <button onclick="ubahQty(${i},1)">+</button>
        </div>
        <div>Rp ${p.harga.toLocaleString("id-ID")}</div>
        <div>Rp ${(p.qty*p.harga).toLocaleString("id-ID")}</div>
        <div><button onclick="hapusItem(${i})">x</button></div>
      </div>`;
  });

  totalItemEl.textContent = totalItem;
  grandTotalEl.textContent = "Rp " + grandTotal.toLocaleString("id-ID");

  hitungKembalian();
}

// ================= QTY LOGIC =================
function setQty(i, val){
  let qty = parseInt(val);

  if(isNaN(qty) || qty <= 0){
    cart.splice(i,1);
  }else{
    cart[i].qty = qty;
  }

  renderCart();
}

function ubahQty(i,d){
  cart[i].qty += d;
  if(cart[i].qty <= 0) cart.splice(i,1);
  renderCart();
}

function hapusItem(i){
  cart.splice(i,1);
  renderCart();
}

// ================= TAMBAH BARANG =================
async function tambahBarang(kode){
  if(!kode) return;

  const r = await fetch("/api/produk/by-barcode",{
    method:"POST",
    headers:{ "Content-Type":"application/json" },
    body: JSON.stringify({ barcode: kode })
  });

  if(!r.ok){
    alert("Produk tidak ditemukan");
    return;
  }

  const p = await r.json();
  const harga = Number(p.harga_pcs) || Number(p.harga_jual) || 0;

  const f = cart.find(x=>x.barcode===p.barcode);
  if(f){
    f.qty++;
  }else{
    cart.push({
      barcode: p.barcode,
      nama: p.nama,
      harga,
      qty: 1
    });
  }

  renderCart();
}

btnTambah.onclick = ()=>{
  tambahBarang(barcode.value.trim());
  barcode.value = "";
};

// ================= SCANNER =================
let scanBuffer = "";
let scanTimer = null;

document.addEventListener("keydown", e=>{
  if(["F1","F2","F3","F4"].includes(e.key)) return;

  if(e.key === "Enter"){
    if(scanBuffer.length >= 3){
      tambahBarang(scanBuffer);
    }
    scanBuffer = "";
    return;
  }

  if(e.key.length !== 1) return;

  if(scanTimer) clearTimeout(scanTimer);
  scanBuffer += e.key;
  scanTimer = setTimeout(()=>scanBuffer="",100);
});

// ================= KEMBALIAN =================
function hitungKembalian(){
  let total = 0;
  cart.forEach(i=> total += i.qty * i.harga);

  const bayar = parseInt(uangDiterima.value) || 0;
  const kembali = bayar - total;

  kembalian.textContent =
    "Rp " + (kembali > 0 ? kembali.toLocaleString("id-ID") : 0);
}
uangDiterima.oninput = hitungKembalian;

// ================= HOLD / PANGGIL =================
async function tahanTransaksi(){
  if(!cart.length) return alert("Keranjang kosong");

  const nama = prompt("Nama / catatan transaksi?");
  if(!nama) return;

  const r = await fetch("/api/hold/add",{
    method:"POST",
    headers:{ "Content-Type":"application/json" },
    body: JSON.stringify({ nama, items: cart })
  });

  if(!r.ok) return alert("Gagal menahan transaksi");

  cart = [];
  holdIdAktif = null;
  uangDiterima.value = "";
  kembalian.textContent = "Rp 0";
  renderCart();
}

async function panggilTransaksi(){
  const r = await fetch("/api/hold/list");
  const list = await r.json();
  if(!list.length) return alert("Tidak ada transaksi tertahan");

  const input = prompt(
    "Masukkan nama / catatan transaksi:\n" +
    list.map(h=>`- ${h.nama}`).join("\n")
  );
  if(!input) return;

  const h = list.find(
    x => x.nama.toLowerCase() === input.toLowerCase()
  );
  if(!h) return alert("Transaksi tidak ditemukan");

  cart = h.items.map(i=>({
    barcode: i.barcode,
    nama: i.nama,
    harga: Number(i.harga),
    qty: Number(i.qty)
  }));

  holdIdAktif = h.holdId;
  uangDiterima.value = "";
  kembalian.textContent = "Rp 0";
  renderCart();
}

// ================= SIMPAN & CETAK =================
async function simpanCetak(jenis, extra={}){
  if(!cart.length) return alert("Keranjang kosong");

  let total = 0;
  cart.forEach(i=> total += i.qty * i.harga);

  if(jenis === "TUNAI"){
    const bayar = parseInt(uangDiterima.value) || 0;
    if(bayar < total){
      alert("Uang diterima kurang");
      return;
    }
  }

  const r = await fetch("/api/transaksi/add",{
    method:"POST",
    headers:{ "Content-Type":"application/json" },
    body: JSON.stringify({
      shiftId,
      jenis,
      items: cart,
      extra,
      holdId: holdIdAktif
    })
  });

  const d = await r.json();
  if(!d.id) return alert("Gagal menyimpan transaksi");

  window.open(`/kasir/struk.html?id=${d.id}`,"struk","width=320,height=600");

  cart = [];
  holdIdAktif = null;
  uangDiterima.value = "";
  kembalian.textContent = "Rp 0";
  renderCart();
}

// ================= BUTTONS =================
btnF1.onclick = tahanTransaksi;
btnF2.onclick = panggilTransaksi;
btnF3.onclick = ()=>simpanCetak("TUNAI");
btnF4.onclick = ()=>modal.classList.remove("hidden");

document.addEventListener("keydown", e=>{
  if(e.key === "F1"){ e.preventDefault(); tahanTransaksi(); }
  if(e.key === "F2"){ e.preventDefault(); panggilTransaksi(); }
  if(e.key === "F3"){ e.preventDefault(); simpanCetak("TUNAI"); }
  if(e.key === "F4"){ e.preventDefault(); modal.classList.remove("hidden"); }
});

// ================= MODAL NON TUNAI =================
btnBatal.onclick = ()=> modal.classList.add("hidden");

metode.onchange = ()=>{
  bankGroup.classList.toggle("hidden", metode.value !== "TRANSFER");
};

btnKonfirmasi.onclick = ()=>{
  if(!cart.length) return alert("Keranjang kosong");
  if(!metode.value) return alert("Metode pembayaran wajib dipilih");
  if(metode.value === "TRANSFER" && !bank.value)
    return alert("Bank wajib dipilih");
  if(!ref.value.trim())
    return alert("Kode referensi wajib diisi");

  modal.classList.add("hidden");

  simpanCetak("NON_TUNAI",{
    metode: metode.value,
    bank: metode.value === "TRANSFER" ? bank.value : "",
    ref: ref.value.trim()
  });

  ref.value = "";
};

// ================= TUTUP KASIR =================
btnTutupKasir.onclick = async ()=>{
  if(!confirm("Tutup kasir?")) return;
  await fetch("/api/shift/close",{
    method:"POST",
    headers:{ "Content-Type":"application/json" },
    body: JSON.stringify({ shiftId })
  });
  location.href = "/login.html";
};
