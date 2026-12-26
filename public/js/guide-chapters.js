/**
 * Chia noi dung huong dan (1 trang dai) thanh tung chuong theo the <h2>, kem muc luc (v4.25).
 * Chi AN chuong khac tren man hinh (class .guide-chapter-off chi co tac dung voi @media screen) -
 * "Xuat PDF" (window.print()) van in DU tat ca chuong.
 */
function renderGuideChapters(body) {
  const chapters = [];
  Array.from(body.children).forEach((node) => {
    if (node.tagName === 'H2' || !chapters.length) {
      const section = document.createElement('section');
      section.className = 'guide-chapter';
      chapters.push({ section, title: node.tagName === 'H2' ? node.textContent.trim() : 'Giới thiệu' });
    }
    chapters[chapters.length - 1].section.append(node);
  });

  const layout = document.createElement('div');
  layout.className = 'guide-layout';
  const toc = document.createElement('nav');
  toc.className = 'guide-toc no-print';
  toc.setAttribute('aria-label', 'Mục lục');
  const content = document.createElement('div');
  content.className = 'guide-content';
  layout.append(toc, content);

  const buttons = chapters.map(({ section, title }, index) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = title;
    btn.addEventListener('click', () => {
      show(index);
      if (layout.getBoundingClientRect().top < 0) layout.scrollIntoView({ block: 'start' });
    });
    toc.append(btn);
    content.append(section);
    return btn;
  });
  body.append(layout);

  function show(index) {
    chapters.forEach(({ section }, i) => section.classList.toggle('guide-chapter-off', i !== index));
    buttons.forEach((b, i) => {
      b.classList.toggle('active', i === index);
      b.setAttribute('aria-current', String(i === index));
    });
    if (toc.scrollWidth > toc.clientWidth) toc.scrollLeft = buttons[index].offsetLeft - toc.offsetLeft - 16;
  }
  show(0);

  // Anh minh hoa thu nho cho gon, bam vao de xem co lon.
  content.querySelectorAll('img.guide-screenshot').forEach((img) => {
    img.tabIndex = 0;
    img.title = 'Bấm để phóng to/thu nhỏ';
    const toggle = () => img.classList.toggle('zoomed');
    img.addEventListener('click', toggle);
    img.addEventListener('keydown', (e) => { if (e.key === 'Enter') toggle(); });
  });
}
