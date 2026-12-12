// Shows the donation cards and the sponsor list that support.js fills in. Text goes in as text, never as HTML.
(() => {
  const config = window.mscreenSupport ?? {};
  const byId = (id) => document.getElementById(id);

  const httpsUrl = (value) => {
    try {
      const url = new URL(String(value));
      return url.protocol === "https:" ? url.href : null;
    } catch {
      return null;
    }
  };

  const coffee = String(config.buyMeACoffee ?? "").trim().replace(/^@/, "");
  if (/^[A-Za-z0-9_.-]+$/.test(coffee)) {
    byId("support-coffee-link").href = `https://buymeacoffee.com/${coffee}`;
    byId("support-coffee").hidden = false;
  }

  const momo = config.momo ?? {};
  const qr = String(momo.qr ?? "").trim();
  if (/^img\/[A-Za-z0-9_.-]+\.(png|jpe?g|webp)$/.test(qr)) {
    const picture = document.createElement("img");
    picture.className = "mt-2 w-48 rounded-box border border-base-300";
    picture.src = qr;
    picture.alt = "MoMo QR code for sending a tip";
    picture.width = 200;
    picture.height = 200;
    const name = String(momo.name ?? "").trim();
    if (name) byId("support-momo-text").textContent = `Scan with the MoMo app. The account name is ${name}.`;
    byId("support-momo").append(picture);
    byId("support-momo").hidden = false;
  }

  const sponsors = Array.isArray(config.sponsors) ? config.sponsors : [];
  const list = byId("sponsor-list");
  for (const sponsor of sponsors) {
    const name = String(sponsor?.name ?? "").trim();
    if (!name) continue;
    const item = document.createElement("li");
    const url = httpsUrl(sponsor.url);
    if (url) {
      const link = document.createElement("a");
      link.href = url;
      link.rel = "noopener sponsored";
      link.textContent = name;
      item.append(link);
    } else {
      item.append(name);
    }
    const note = String(sponsor.note ?? "").trim();
    if (note) {
      const small = document.createElement("small");
      small.textContent = ` · ${note}`;
      item.append(small);
    }
    list.append(item);
  }
  if (list.children.length) byId("sponsors").hidden = false;

  // The pictures are larger than they are shown; a click opens one larger, on this page (PhotoSwipe).
  for (const picture of document.querySelectorAll(".shot img")) {
    const link = document.createElement("a");
    link.href = picture.getAttribute("src");
    link.title = "Open the picture larger";
    link.className = "cursor-zoom-in";
    link.dataset.pswpWidth = picture.getAttribute("width");
    link.dataset.pswpHeight = picture.getAttribute("height");
    picture.replaceWith(link);
    link.append(picture);
  }
  if (window.PhotoSwipeLightbox && window.PhotoSwipe) {
    const lightbox = new window.PhotoSwipeLightbox({
      gallery: ".shot",
      children: "a",
      pswpModule: window.PhotoSwipe,
      bgOpacity: 0.92,
      wheelToZoom: true,
      closeTitle: "Close (Esc)",
      zoomTitle: "Zoom in or out (Z)",
    });
    lightbox.init();
  }
})();
