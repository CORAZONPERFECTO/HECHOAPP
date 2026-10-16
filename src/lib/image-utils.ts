/**
 * Compresses and resizes an image file safely.
 * Falls back to the original file Blob if the browser cannot decode the format on canvas (e.g. HEIC/HEIF).
 * @param file The original image file.
 * @param maxWidth The maximum width/height of the output image.
 * @param quality The quality of the output image (0 to 1).
 * @returns A Promise that resolves to the compressed Blob (or original file on fallback).
 */
export async function compressImage(file: File, maxWidth: number = 2048, quality: number = 0.92): Promise<Blob> {
    if (!file || typeof window === 'undefined') {
        return file;
    }

    const renderSourceToBlob = (
        source: CanvasImageSource,
        rawWidth: number,
        rawHeight: number
    ): Promise<Blob> => {
        return new Promise((resolve) => {
            try {
                let width = rawWidth || 1280;
                let height = rawHeight || 960;

                const MAX = maxWidth;
                if (width > MAX || height > MAX) {
                    if (width > height) {
                        height = Math.round((height * MAX) / width);
                        width = MAX;
                    } else {
                        width = Math.round((width * MAX) / height);
                        height = MAX;
                    }
                }

                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;

                const ctx = canvas.getContext('2d');
                if (!ctx) {
                    resolve(file);
                    return;
                }

                const outputType = file.type === 'image/png' || file.type === 'image/webp' ? file.type : 'image/jpeg';
                if (outputType === 'image/jpeg') {
                    ctx.fillStyle = '#FFFFFF';
                    ctx.fillRect(0, 0, width, height);
                }

                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(source, 0, 0, width, height);

                canvas.toBlob(
                    (blob) => {
                        if (blob && blob.size > 0) {
                            resolve(blob);
                        } else {
                            resolve(file);
                        }
                    },
                    outputType,
                    quality
                );
            } catch (err) {
                console.warn("Canvas compression fallback to original file:", err);
                resolve(file);
            }
        });
    };

    // 1. Try modern createImageBitmap first (fast, low memory overhead)
    if (typeof createImageBitmap === 'function') {
        try {
            const bitmap = await createImageBitmap(file);
            const blob = await renderSourceToBlob(bitmap, bitmap.width, bitmap.height);
            if (typeof bitmap.close === 'function') {
                bitmap.close();
            }
            return blob;
        } catch {
            // Fall through to HTMLImageElement + ObjectURL
        }
    }

    // 2. Fallback to HTMLImageElement with ObjectURL (avoids huge Base64 strings in memory)
    return new Promise((resolve) => {
        let objectUrl = '';
        try {
            objectUrl = URL.createObjectURL(file);
            const img = new Image();

            img.onload = async () => {
                if (objectUrl) URL.revokeObjectURL(objectUrl);
                const blob = await renderSourceToBlob(
                    img,
                    img.naturalWidth || img.width,
                    img.naturalHeight || img.height
                );
                resolve(blob);
            };

            img.onerror = () => {
                if (objectUrl) URL.revokeObjectURL(objectUrl);
                console.warn(`Browser could not decode ${file.name} (${file.type || 'unknown'}) on canvas; uploading original file.`);
                resolve(file);
            };

            img.src = objectUrl;
        } catch (err) {
            if (objectUrl) URL.revokeObjectURL(objectUrl);
            console.warn("Error creating ObjectURL for compression, using original file:", err);
            resolve(file);
        }
    });
}

