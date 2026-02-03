// load layout
fetch("layout.html")
  .then(res => res.text())
  .then(html => {
    document.body.insertAdjacentHTML("afterbegin", html);

    // highlight menu aktif
    const page = location.pathname.split("/").pop();
    document.querySelectorAll(".menu-btn").forEach(btn => {
      if (btn.getAttribute("href") === page) {
        btn.classList.add("active");
      }
    });
  });
