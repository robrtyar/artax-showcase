/**
 * Подготовка снимка к отправке.
 *
 * Телефон снимает кадры на 3–8 МБ, а на доске они показываются карточкой
 * в пол-экрана. Отправлять оригинал — значит зря тратить и место в хранилище,
 * и трафик водителя, у которого мобильный интернет. Поэтому уменьшаем прямо
 * в приложении: длинная сторона до 1280 точек, JPEG — выходит 150–300 КБ.
 */

const MAX_SIDE = 1280;
const QUALITY = 0.75;

export interface PreparedPhoto {
  base64: string;
  contentType: 'image/jpeg';
  /** Для предпросмотра до отправки. */
  previewUrl: string;
}

export async function preparePhoto(file: File): Promise<PreparedPhoto> {
  const bitmap = await loadImage(file);

  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Не удалось обработать снимок');
  ctx.drawImage(bitmap, 0, 0, width, height);

  const dataUrl = canvas.toDataURL('image/jpeg', QUALITY);
  return {
    base64: dataUrl.slice(dataUrl.indexOf(',') + 1),
    contentType: 'image/jpeg',
    previewUrl: dataUrl,
  };
}

/**
 * createImageBitmap быстрее, но есть не везде; запасной путь через <img>
 * работает в любом вебвью, включая старые Android.
 */
async function loadImage(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file);
    } catch {
      /* падаем в запасной путь */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Не удалось прочитать снимок'));
      img.src = url;
    });
  } finally {
    // Отзываем после загрузки: иначе ссылка висит в памяти до перезагрузки.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
