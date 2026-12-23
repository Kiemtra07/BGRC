// WebView2 không đưa nội dung tệp chọn từ đĩa vào yêu cầu gửi tới giao thức riêng của ứng dụng, nên tệp
// đến nơi còn 0 byte. Đoạn này đọc tệp vào bộ nhớ ngay trước khi gửi. Bản web không chạy đoạn này.
(() => {
  const send = window.fetch.bind(window);
  const inMemory = async blob => {
    const bytes = await blob.arrayBuffer();
    return blob instanceof File
      ? new File([bytes], blob.name, { type: blob.type, lastModified: blob.lastModified })
      : new Blob([bytes], { type: blob.type });
  };
  window.fetch = async (input, init) => {
    const body = init?.body;
    if (body instanceof Blob) return send(input, { ...init, body: await inMemory(body) });
    if (body instanceof FormData) {
      const copy = new FormData();
      for (const [name, value] of body.entries()) copy.append(name, value instanceof Blob ? await inMemory(value) : value);
      return send(input, { ...init, body: copy });
    }
    return send(input, init);
  };
})();
