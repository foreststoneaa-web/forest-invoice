// Register the service worker (home-screen app) and wire up the upload form.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
}

document.addEventListener("DOMContentLoaded", () => {
  // ---- receipt upload with preview + progress
  const form = document.getElementById("upload-form");
  if (form) {
    const input = form.querySelector("input[type=file]");
    const preview = document.getElementById("preview");
    const progress = document.getElementById("progress");
    const submit = form.querySelector("button[type=submit]");
    const label = document.getElementById("file-label");
    input.addEventListener("change", () => {
      preview.innerHTML = "";
      const files = Array.from(input.files || []);
      label.textContent = files.length ? `${files.length} 枚選択` : "写真を撮る / 選ぶ";
      files.slice(0, 8).forEach((f) => {
        const img = document.createElement("img");
        img.src = URL.createObjectURL(f);
        preview.appendChild(img);
      });
      submit.disabled = files.length === 0;
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!input.files.length) return;
      submit.disabled = true;
      progress.classList.add("show");
      const data = new FormData(form);
      fetch(form.action, { method: "POST", body: data, headers: { Accept: "application/json" } })
        .then(async (r) => {
          const body = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`);
          const q = new URLSearchParams({ msg: body.message || "", kind: body.kind || "info" });
          window.location.href = `${body.redirect}?${q}`;
        })
        .catch((err) => {
          progress.classList.remove("show");
          submit.disabled = false;
          alert(err.message || "アップロードに失敗しました");
          if (err.message && err.message.includes("既に登録")) window.location.reload();
        });
    });
  }

  // ---- receipt edit: add line, recalc amount hints
  const addBtn = document.getElementById("add-item");
  if (addBtn) {
    addBtn.addEventListener("click", () => {
      const list = document.getElementById("items");
      const tpl = document.getElementById("item-template").innerHTML;
      const idx = list.querySelectorAll(".item").length;
      const div = document.createElement("div");
      div.innerHTML = tpl.replaceAll("__IDX__", idx);
      list.appendChild(div.firstElementChild);
    });
  }
  document.querySelectorAll("[data-confirm]").forEach((el) => {
    el.addEventListener("submit", (e) => {
      if (!confirm(el.dataset.confirm)) e.preventDefault();
    });
  });
});
