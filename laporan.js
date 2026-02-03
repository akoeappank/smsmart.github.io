const user = JSON.parse(localStorage.getItem("loginUser"));
if (!user || user.role !== "admin") location.href = "dashboard.html";

function init(k){
  if(!localStorage.getItem(k)) localStorage.setItem(k, JSON.stringify([]));
}
init("transaksi");
init("pengeluaran");

function loadLaporan(){
  const tgl = document.getElementById("filterTanggal").value;
  const transaksi = JSON.parse(localStorage.getItem("transaksi"));
  const pengeluaran = JSON.parse(localStorage.getItem("pengeluaran"));

  let totalMasuk = 0;
  transaksi.forEach(t=>{
    if(!tgl || t.tanggal === tgl){
      totalMasuk += t.total;
    }
  });

  document.getElementById("totalMasuk").innerText =
    "Rp " + totalMasuk.toLocaleString();

  let list = document.getElementById("listPengeluaran");
  list.innerHTML = "";
  let totalKeluar = 0;

  pengeluaran.forEach(p=>{
    if(!tgl || p.tanggal === tgl){
      totalKeluar += p.nominal;
      list.innerHTML += `
        <tr>
          <td>${p.tanggal}</td>
          <td>${p.jenis}</td>
          <td>${p.keterangan}</td>
          <td class="right">Rp ${p.nominal.toLocaleString()}</td>
        </tr>
      `;
    }
  });

  document.getElementById("totalKeluar").innerText =
    "Rp " + totalKeluar.toLocaleString();

  const laba = totalMasuk - totalKeluar;
  document.getElementById("labaBersih").innerText =
    (laba >= 0 ? "LABA: Rp " : "RUGI: Rp ") + laba.toLocaleString();
}

function tambahPengeluaran(){
  const jenis = document.getElementById("jenisPengeluaran").value;
  const ket = document.getElementById("ketPengeluaran").value;
  const nom = Number(document.getElementById("nominalPengeluaran").value);
  if(!ket || !nom) return alert("Lengkapi data");

  const data = JSON.parse(localStorage.getItem("pengeluaran"));
  data.push({
    tanggal: new Date().toISOString().slice(0,10),
    jenis,
    keterangan: ket,
    nominal: nom
  });
  localStorage.setItem("pengeluaran", JSON.stringify(data));
  loadLaporan();
}

loadLaporan();
