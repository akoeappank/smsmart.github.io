const id = new URLSearchParams(location.search).get("id");

(async()=>{
  const r = await fetch(`/api/transaksi/get?id=${id}`);
  const d = await r.json();

  info.innerHTML = `
Tanggal : ${d.tanggal}<br>
Jam     : ${d.jam}<br>
Kasir   : ${d.shiftId || "-"}<br>
Metode  : ${d.jenis}
`;

  let total=0;
  items.innerHTML = d.items.map(i=>{
    const sub = i.qty * (i.harga||0);
    total+=sub;
    return `<div>${i.barcode}<br>${i.qty} x ${i.harga} = ${sub}</div>`;
  }).join("");

  totalDiv.innerHTML = `<b>Total: Rp ${total.toLocaleString("id-ID")}</b>`;

  // cetak lalu tutup popup
  setTimeout(()=>{
    window.print();
    setTimeout(()=>window.close(),500);
  },300);
})();
