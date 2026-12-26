requireAuth();
renderTopbar('guide-business');

const guideBody = document.getElementById('guideBody');

document.getElementById('exportPdfBtn').addEventListener('click', () => window.print());

load();

async function load() {
  try {
    const data = await apiFetch('/guides/business');
    // Noi dung tra ve la HTML TINH do doi phat trien tu viet (xem
    // src/content/guideContent.js) - KHONG phai du lieu nguoi dung/DB, an toan chen truc tiep
    // (khac voi moi noi dung khac trong app luon phai escapeHtml() truoc).
    guideBody.innerHTML = data.html;
    renderGuideChapters(guideBody);
  } catch (err) {
    guideBody.innerHTML = `<p class="text-danger">${escapeHtmlGuide(err.message)}</p>`;
  }
}

function escapeHtmlGuide(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
