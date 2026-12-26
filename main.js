(function () {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const dz = $("#dropzone");
  const input = $("#apkInput");
  const dzTitle = $("#dzTitle");
  const dzSub = $("#dzSub");
  const submitBtn = $("#submitBtn");
  const formNote = $("#formNote");
  const progressWrap = $("#progressWrap");
  const progressFill = $("#progressFill");
  const progressLabel = $("#progressLabel");
  const progressBarWrap = $("#progressBarWrap");
  const stepsEl = $("#steps");
  const resultEl = $("#result");

  let selectedFile = null;
  let serverOk = null; // null=desconhecido, true=online, false=offline(demo)

  const MOD_LABELS = {
    money: "Money infinito",
    moedas: "Moedas/gemas infinitas",
    vidas: "Vidas infinitas",
    desbloqueado: "Tudo desbloqueado",
    "sem-anuncios": "Sem anúncios",
  };

  function humanSize(bytes) {
    if (bytes < 1024) return bytes + " B";
    const units = ["KB", "MB", "GB", "TB"];
    let v = bytes, i = -1;
    do { v /= 1024; i++; } while (v >= 1024 && i < units.length - 1);
    return v.toFixed(1).replace(".", ",") + " " + units[i];
  }

  function selectedMods() {
    return Array.from(document.querySelectorAll("#modChips input:checked")).map((c) => c.value);
  }

  function setNote(text, isError) {
    formNote.textContent = text;
    formNote.className = "form-note" + (isError ? " error" : "");
  }

  function setFile(file) {
    if (!file) return;
    if (!/\.apk$/i.test(file.name)) {
      setNote("Esse arquivo não é um APK. Escolha um arquivo que termine em .apk.", true);
      dz.classList.remove("has-file");
      submitBtn.disabled = true;
      selectedFile = null;
      return;
    }
    selectedFile = file;
    dz.classList.add("has-file");
    dzTitle.textContent = file.name;
    dzSub.textContent = humanSize(file.size) + " • pronto para enviar";
    submitBtn.disabled = false;
    setNote("Arquivo selecionado. Toque em \"Enviar e modificar\".");
  }

  // drag & drop
  ["dragenter", "dragover"].forEach((ev) =>
    dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("drag"); }));
  ["dragleave", "drop"].forEach((ev) =>
    dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("drag"); }));
  dz.addEventListener("drop", (e) => {
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) setFile(f);
  });
  input.addEventListener("change", () => { if (input.files[0]) setFile(input.files[0]); });

  // ---------- progresso e etapas ----------
  function setProgress(pct, label) {
    progressWrap.hidden = false;
    progressFill.style.width = pct + "%";
    progressLabel.textContent = label || Math.round(pct) + "%";
    progressBarWrap.setAttribute("aria-valuenow", Math.round(pct));
  }

  const STEP_ORDER = ["received", "analyzing", "searching", "patching", "done"];
  function setStep(name) {
    stepsEl.hidden = false;
    const idx = STEP_ORDER.indexOf(name);
    stepsEl.querySelectorAll("li").forEach((li) => {
      const i = STEP_ORDER.indexOf(li.dataset.step);
      li.classList.toggle("done", i < idx || name === "done" && i <= idx);
      li.classList.toggle("active", i === idx && name !== "done");
      if (name === "done") li.classList.add("done");
    });
  }
  function resetSteps() {
    stepsEl.querySelectorAll("li").forEach((li) => li.classList.remove("done", "active"));
  }

  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  // ---------- histórico (este aparelho) ----------
  const LS_KEY = "modforge_jobs";
  function loadMine() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || "[]"); } catch (e) { return []; }
  }
  function saveMine(entry) {
    const list = loadMine();
    list.unshift(entry);
    try { localStorage.setItem(LS_KEY, JSON.stringify(list.slice(0, 20))); } catch (e) {}
    renderMine();
  }
  function renderMine() {
    const list = loadMine();
    const ul = $("#mineList");
    const empty = $("#mineEmpty");
    ul.innerHTML = "";
    empty.hidden = list.length > 0;
    list.forEach((j) => {
      const li = document.createElement("li");
      const left = document.createElement("div");
      const name = document.createElement("div");
      name.className = "m-name";
      name.textContent = j.name;
      const meta = document.createElement("div");
      meta.className = "m-meta";
      meta.textContent = j.sizeText + " • " + j.date;
      left.appendChild(name); left.appendChild(meta);
      const mods = document.createElement("span");
      mods.className = "m-mods";
      mods.textContent = (j.mods || []).map((m) => MOD_LABELS[m] || m).join(", ");
      li.appendChild(left); li.appendChild(mods);
      ul.appendChild(li);
    });
  }

  // ---------- resultado ----------
  function showResult(data, isDemo) {
    $("#resName").textContent = data.name;
    const badge = $("#resBadge");
    badge.textContent = isDemo ? "Modo demonstração" : "Concluído";
    badge.className = "badge" + (isDemo ? " demo" : "");
    $("#resPackage").textContent = data.packageName || "—";
    $("#resVersion").textContent = data.version || "—";
    $("#resSize").textContent = data.sizeText || humanSize(data.size || 0);
    $("#resHash").textContent = data.sha256 ? data.sha256.slice(0, 24) + "…" : "—";
    $("#resMods").textContent = "Mods: " + (data.mods || []).map((m) => MOD_LABELS[m] || m).join(", ");
    $("#resNote").textContent = data.note || "";
    const dl = $("#resDownload");
    dl.href = data.downloadUrl;
    dl.setAttribute("download", data.downloadName || "");
    dl.textContent = isDemo ? "Baixar arquivo enviado" : "Baixar APK modificado";
    resultEl.hidden = false;
    resultEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  // ---------- fluxo com servidor ----------
  async function ensureServer() {
    if (serverOk !== null) return serverOk;
    try {
      const r = await fetch("/api/health", { cache: "no-store" });
      serverOk = r.ok;
    } catch (e) { serverOk = false; }
    $("#footerMode").textContent = serverOk ? "servidor online" : "modo demonstração (abra pelo servidor para análise real)";
    return serverOk;
  }

  function uploadWithProgress(url, blob, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", url);
      xhr.upload.addEventListener("progress", (e) => {
        if (e.lengthComputable) onProgress((e.loaded / e.total) * 100);
      });
      xhr.addEventListener("load", () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try { resolve(JSON.parse(xhr.responseText)); } catch (e) { resolve({}); }
        } else reject(new Error("HTTP " + xhr.status));
      });
      xhr.addEventListener("error", () => reject(new Error("falha de rede no envio")));
      xhr.send(blob);
    });
  }

  async function runServerFlow(file, mods) {
    setStep("received");
    const created = await fetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: file.name,
        size: file.size,
        mods: mods,
        gameName: $("#gameName").value.trim(),
      }),
    }).then((r) => r.json());

    setProgress(0, "Enviando… 0%");
    await uploadWithProgress(created.uploadUrl, file, (pct) => {
      setProgress(pct * 0.7, "Enviando… " + Math.round(pct) + "%");
    });
    setProgress(70, "Enviado. Analisando…");
    setStep("analyzing");
    const proc = fetch("/api/jobs/" + created.id + "/process", { method: "POST" })
      .then((r) => r.json());
    // etapas visuais enquanto o servidor analisa
    await sleep(1400); setStep("searching"); setProgress(82, "Procurando valores…");
    await sleep(1200); setStep("patching"); setProgress(92, "Aplicando mods…");
    const data = await proc;
    setStep("done");
    setProgress(100, "Pronto!");
    return data;
  }

  async function runDemoFlow(file, mods) {
    // roda no navegador quando a página é aberta fora do servidor:
    // lê o arquivo, calcula o hash e anima o progresso real de leitura.
    const buf = await file.arrayBuffer();
    setStep("received");
    setProgress(35, "Lendo arquivo…");
    const hashBuf = await crypto.subtle.digest("SHA-256", buf);
    const sha = Array.from(new Uint8Array(hashBuf)).map((b) => b.toString(16).padStart(2, "0")).join("");
    await sleep(500); setStep("analyzing"); setProgress(55, "Analisando…");
    await sleep(800); setStep("searching"); setProgress(75, "Procurando valores…");
    await sleep(800); setStep("patching"); setProgress(90, "Aplicando mods…");
    await sleep(600); setStep("done"); setProgress(100, "Pronto!");
    const blob = new Blob([buf], { type: file.type || "application/octet-stream" });
    const base = file.name.replace(/\.apk$/i, "");
    return {
      name: $("#gameName").value.trim() || base,
      packageName: "",
      version: "",
      sizeText: humanSize(file.size),
      size: file.size,
      sha256: sha,
      mods: mods,
      note: "Você abriu o site fora do servidor do ModForge, então ele rodou em modo demonstração: o arquivo foi lido e conferido aqui no navegador. Para análise completa e download processado, abra o site pelo endereço do servidor.",
      downloadUrl: URL.createObjectURL(blob),
      downloadName: base + "_mod.apk",
    };
  }

  $("#modForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!selectedFile) return;
    const mods = selectedMods();
    submitBtn.disabled = true;
    resultEl.hidden = true;
    resetSteps();
    stepsEl.hidden = false;
    setProgress(0, "Preparando…");
    try {
      const online = await ensureServer();
      const data = online
        ? await runServerFlow(selectedFile, mods)
        : await runDemoFlow(selectedFile, mods);
      if (!online) serverOk = false;
      showResult(data, !online);
      saveMine({
        name: data.name || selectedFile.name,
        sizeText: data.sizeText || humanSize(selectedFile.size),
        date: new Date().toLocaleDateString("pt-BR"),
        mods: mods,
      });
      setNote("Processo concluído. O download está logo abaixo.");
    } catch (err) {
      setNote("Não consegui concluir: " + (err && err.message ? err.message : err) + ". Tente de novo.", true);
      submitBtn.disabled = false;
    }
  });

  $("#resAgain").addEventListener("click", () => {
    resultEl.hidden = true;
    stepsEl.hidden = true;
    progressWrap.hidden = true;
    input.value = "";
    selectedFile = null;
    dz.classList.remove("has-file");
    dzTitle.textContent = "Arraste o APK pra cá ou toque pra escolher";
    dzSub.textContent = ".apk • o nome e o tamanho aparecem aqui";
    submitBtn.disabled = true;
    setNote("Escolha um APK para habilitar o botão.");
    dz.scrollIntoView({ behavior: "smooth", block: "center" });
  });

  renderMine();
  ensureServer();
})();
