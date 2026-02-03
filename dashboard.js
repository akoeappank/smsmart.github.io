const transaksi = JSON.parse(localStorage.getItem("transaksi") || "[]");
const pengeluaran = JSON.parse(localStorage.getItem("pengeluaran") || "[]");
const hariIni = new Date().toISOString().slice(0,10);

let totalHari = 0, totalAll = 0, totalKeluar = 0;

transaksi.forEach(t=>{
  totalAll += t.total;
  if(t.tanggal === hariIni) totalHari += t.total;
});

pengeluaran.forEach(p=>{
  totalKeluar += p.nominal;
});

document.getElementById("dHari").innerText = "Penjualan Hari Ini\nRp " + totalHari.toLocaleString();
document.getElementById("dTotal").innerText = "Total Penjualan\nRp " + totalAll.toLocaleString();
document.getElementById("dKeluar").innerText = "Total Pengeluaran\nRp " + totalKeluar.toLocaleString();
document.getElementById("dLaba").innerText = "Laba Bersih\nRp " + (totalAll-totalKeluar).toLocaleString();

// Grafik
const ctx = document.getElementById("grafikHarian");
new Chart(ctx,{
  type:"bar",
  data:{
    labels:["Hari Ini"],
    datasets:[{
      label:"Penjualan",
      data:[totalHari]
    }]
  }
});
