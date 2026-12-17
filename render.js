// 纯 Canvas 合成：海报模板与水印
// 算法参考 MIT 协议的 pageops-screenshot-desktop-tool（src/renderer/utils/posterGenerator.ts），
// 已改写为浏览器原生 JS，未引入任何依赖。
const PageOpsRender = (() => {
  const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

  const TEMPLATES = [
    { id: 'instagram-product', name: 'Instagram 1080×1350', width: 1080, height: 1350 },
    { id: 'instagram-story', name: 'Story 1080×1920', width: 1080, height: 1920 },
    { id: 'facebook-ad', name: 'Facebook ad 1200×628', width: 1200, height: 628 },
    { id: 'twitter-card', name: 'X card 1200×675', width: 1200, height: 675 },
    { id: 'trust-badge', name: 'Trust badge 800×800', width: 800, height: 800 },
  ];

  const DEFAULT_CONFIG = {
    title: '',
    subtitle: '',
    brandText: 'Captured with PageOps',
    showBrand: true,
    showUrl: true,
    showTimestamp: true,
    showDeviceInfo: true,
    accentColor: '#6366f1',
    backgroundStyle: 'gradient',
  };

  function roundRect(ctx, x, y, width, height, radius) {
    const r = Math.min(radius, width / 2, height / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + width, y, x + width, y + height, r);
    ctx.arcTo(x + width, y + height, x, y + height, r);
    ctx.arcTo(x, y + height, x, y, r);
    ctx.arcTo(x, y, x + width, y, r);
    ctx.closePath();
  }

  // 超长文本按宽度截断，避免溢出画布
  function fitText(ctx, text, maxWidth) {
    if (!text) return '';
    if (ctx.measureText(text).width <= maxWidth) return text;
    let out = text;
    while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) out = out.slice(0, -1);
    return `${out}…`;
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname;
    } catch {
      return (url || '').slice(0, 40);
    }
  }

  function paintBackground(ctx, template, config) {
    const { width, height } = template;
    if (config.backgroundStyle === 'gradient') {
      const gradient = ctx.createLinearGradient(0, 0, width, height);
      gradient.addColorStop(0, '#fef3c7');
      gradient.addColorStop(0.5, '#fde68a');
      gradient.addColorStop(1, '#fcd34d');
      ctx.fillStyle = gradient;
    } else if (config.backgroundStyle === 'dark') {
      const gradient = ctx.createLinearGradient(0, 0, width, height);
      gradient.addColorStop(0, '#1e293b');
      gradient.addColorStop(1, '#0f172a');
      ctx.fillStyle = gradient;
    } else {
      ctx.fillStyle = '#ffffff';
    }
    ctx.fillRect(0, 0, width, height);

    // 微弱点阵纹理
    ctx.save();
    ctx.globalAlpha = 0.03;
    ctx.fillStyle = config.accentColor;
    for (let x = 0; x < width; x += 40) {
      for (let y = 0; y < height; y += 40) {
        ctx.beginPath();
        ctx.arc(x, y, 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  // 截图画框：横版铺满、竖版按比例居中并留出信息区
  function paintScreenshot(ctx, img, template, config) {
    const { width, height } = template;
    const horizontal = template.id === 'twitter-card' || template.id === 'facebook-ad';
    let frameX = 0;
    let frameY = 0;
    let frameWidth = width;
    let frameHeight = height;
    let fullBleed = false;

    if (horizontal) {
      fullBleed = true;
    } else if (template.id === 'instagram-product' || template.id === 'instagram-story') {
      frameWidth = width * 0.92;
      frameHeight = frameWidth * (img.height / img.width);
      if (frameHeight >= height * 0.9) {
        fullBleed = true;
        frameWidth = width;
        frameHeight = height;
      } else {
        const maxHeight = height * 0.62;
        if (frameHeight > maxHeight) {
          frameHeight = maxHeight;
          frameWidth = frameHeight * (img.width / img.height);
        }
        frameX = (width - frameWidth) / 2;
        frameY = Math.max(height * 0.03, (height * 0.62 - frameHeight) / 2);
      }
    } else {
      frameWidth = width * 0.85;
      frameHeight = frameWidth * (img.height / img.width);
      const maxHeight = height * 0.72;
      if (frameHeight > maxHeight) {
        frameHeight = maxHeight;
        frameWidth = maxHeight * (img.width / img.height);
      }
      frameX = (width - frameWidth) / 2;
      frameY = height * 0.12;
    }

    const radius = fullBleed ? 0 : 20;
    const padding = fullBleed ? 0 : 8;

    if (!fullBleed) {
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.2)';
      ctx.shadowBlur = 30;
      ctx.shadowOffsetY = 15;
      roundRect(ctx, frameX - padding, frameY - padding, frameWidth + padding * 2, frameHeight + padding * 2, radius + 4);
      ctx.fillStyle = '#1f2937';
      ctx.fill();
      ctx.restore();
    }

    ctx.save();
    if (fullBleed) {
      ctx.beginPath();
      ctx.rect(0, 0, width, height);
    } else {
      roundRect(ctx, frameX, frameY, frameWidth, frameHeight, radius);
    }
    ctx.clip();

    if (fullBleed) {
      // 等比铺满宽度，顶部对齐，底部裁切
      const scale = width / img.width;
      const drawHeight = img.height * scale;
      const drawY = drawHeight < height ? (height - drawHeight) / 2 : 0;
      ctx.drawImage(img, 0, drawY, width, drawHeight);
    } else {
      ctx.drawImage(img, frameX, frameY, frameWidth, frameHeight);
    }
    ctx.restore();

    // 手机刘海
    if (!fullBleed && template.id.indexOf('instagram') !== -1) {
      const notchWidth = Math.round(width * 0.074);
      const notchHeight = Math.round(width * 0.023);
      ctx.fillStyle = '#1f2937';
      roundRect(ctx, frameX + (frameWidth - notchWidth) / 2, frameY - padding, notchWidth, notchHeight, 12);
      ctx.fill();
    }

    return { bottomY: frameY + frameHeight + padding, fullBleed };
  }

  // 横版模板：底部渐变蒙层 + 左下文本
  function paintHorizontalOverlay(ctx, template, config, meta) {
    const { width, height } = template;
    const hasText = !!(config.title || config.subtitle);
    const scrimHeight = hasText ? Math.round(height * 0.52) : 80;

    const scrim = ctx.createLinearGradient(0, height - scrimHeight, 0, height);
    scrim.addColorStop(0, 'rgba(0,0,0,0)');
    scrim.addColorStop(0.35, 'rgba(0,0,0,0.6)');
    scrim.addColorStop(1, 'rgba(0,0,0,0.93)');
    ctx.fillStyle = scrim;
    ctx.fillRect(0, height - scrimHeight, width, scrimHeight);

    const padX = 60;
    const maxWidth = width - padX * 2;
    let textY = height - 56;

    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';

    if (config.showUrl) {
      ctx.font = `20px ${FONT}`;
      ctx.fillStyle = 'rgba(255,255,255,0.6)';
      const parts = [hostOf(meta.url)];
      if (config.showTimestamp) parts.push(new Date(meta.timestamp).toLocaleDateString());
      ctx.fillText(parts.join(' · '), padX, textY);
      textY -= 36;
    }

    if (config.subtitle) {
      ctx.font = `22px ${FONT}`;
      ctx.fillStyle = 'rgba(255,255,255,0.78)';
      ctx.fillText(fitText(ctx, config.subtitle, maxWidth), padX, textY);
      textY -= 40;
    }

    if (config.title) {
      ctx.font = `bold 44px ${FONT}`;
      ctx.fillStyle = '#ffffff';
      ctx.fillText(fitText(ctx, config.title, maxWidth), padX, textY);
    }

    if (config.showBrand && config.brandText) {
      ctx.font = `18px ${FONT}`;
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText(config.brandText, width - padX, height - 28);
    }
    ctx.restore();
  }

  // 竖版短截图：下方信息卡（桌面版同款布局）
  function paintInstagramInfoCard(ctx, template, config, meta, screenshotBottomY) {
    const { width, height } = template;
    const cardY = screenshotBottomY;
    const cardHeight = height - screenshotBottomY;
    const accent = config.accentColor;

    const cardGradient = ctx.createLinearGradient(0, cardY, 0, height);
    cardGradient.addColorStop(0, `${accent}cc`);
    cardGradient.addColorStop(1, `${accent}ff`);
    ctx.fillStyle = cardGradient;
    ctx.fillRect(0, cardY, width, cardHeight);

    const pad = 60;
    const maxWidth = width - pad * 2;
    let textY = cardY + pad;

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';

    if (config.title) {
      ctx.font = `bold 52px ${FONT}`;
      ctx.fillStyle = '#ffffff';
      ctx.fillText(fitText(ctx, config.title, maxWidth), width / 2, textY + 52);
      textY += 52 + 28;
    }
    if (config.subtitle) {
      ctx.font = `28px ${FONT}`;
      ctx.fillStyle = 'rgba(255,255,255,0.82)';
      ctx.fillText(fitText(ctx, config.subtitle, maxWidth), width / 2, textY + 28);
      textY += 28 + 32;
    }
    if (config.showUrl) {
      ctx.font = `22px ${FONT}`;
      ctx.fillStyle = 'rgba(255,255,255,0.65)';
      ctx.fillText(hostOf(meta.url), width / 2, textY + 22);
      textY += 22 + 24;
    }
    if (config.showBrand && config.brandText) {
      ctx.font = `20px ${FONT}`;
      ctx.fillStyle = 'rgba(255,255,255,0.5)';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText(config.brandText, width - 48, height - 40);
    }
    ctx.restore();
  }

  // 方形/其它模板：截图下方信息区
  function paintInfoOverlay(ctx, template, config, meta, screenshotBottomY) {
    const { width, height } = template;
    const dark = config.backgroundStyle === 'dark';
    const maxWidth = width - 96;
    let textY = screenshotBottomY + 56;

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';

    if (config.title) {
      ctx.font = `bold 42px ${FONT}`;
      ctx.fillStyle = dark ? '#ffffff' : '#1f2937';
      ctx.fillText(fitText(ctx, config.title, maxWidth), width / 2, Math.min(textY, height - 120));
      textY += 55;
    }
    if (config.subtitle) {
      ctx.font = `24px ${FONT}`;
      ctx.fillStyle = dark ? '#9ca3af' : '#6b7280';
      ctx.fillText(fitText(ctx, config.subtitle, maxWidth), width / 2, Math.min(textY, height - 70));
      textY += 40;
    }
    if (config.showUrl || config.showTimestamp) {
      const parts = [];
      if (config.showUrl) parts.push(hostOf(meta.url));
      if (config.showTimestamp) parts.push(new Date(meta.timestamp).toLocaleDateString());
      if (config.showDeviceInfo && meta.viewport && meta.viewport.width) {
        parts.push(`${meta.viewport.width}×${meta.viewport.height}`);
      }
      ctx.font = `18px ${FONT}`;
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(fitText(ctx, parts.join(' · '), maxWidth), width / 2, Math.min(textY + 20, height - 40));
    }
    if (config.showBrand && config.brandText) {
      ctx.font = `18px ${FONT}`;
      ctx.fillStyle = dark ? 'rgba(255,255,255,0.45)' : 'rgba(15,23,42,0.35)';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText(config.brandText, width - 48, height - 30);
    }
    ctx.restore();
  }

  // 水印：文字 + 5 档位置 + 透明度
  function paintWatermark(ctx, width, height, watermark) {
    if (!watermark || !watermark.enabled || !watermark.text) return;

    const size = watermark.fontSize || Math.round(Math.min(width, height) * 0.026);
    const padX = Math.round(size * 0.7);
    const padY = Math.round(size * 0.32);
    const margin = Math.round(Math.min(width, height) * 0.035);

    ctx.save();
    ctx.font = `600 ${size}px ${FONT}`;
    const textWidth = ctx.measureText(watermark.text).width;
    const boxWidth = textWidth + padX * 2;
    const boxHeight = size + padY * 2;

    let x;
    let y;
    switch (watermark.position) {
      case 'bottom-left':
        x = margin;
        y = height - margin - boxHeight;
        break;
      case 'top-left':
        x = margin;
        y = margin;
        break;
      case 'top-right':
        x = width - margin - boxWidth;
        y = margin;
        break;
      case 'center':
        x = (width - boxWidth) / 2;
        y = (height - boxHeight) / 2;
        break;
      default:
        x = width - margin - boxWidth;
        y = height - margin - boxHeight;
    }

    ctx.globalAlpha = Number.isFinite(watermark.opacity) ? watermark.opacity : 0.7;

    if (watermark.backgroundColor) {
      ctx.fillStyle = watermark.backgroundColor;
      roundRect(ctx, x, y, boxWidth, boxHeight, boxHeight / 2);
      ctx.fill();
    } else {
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = 6;
    }

    ctx.fillStyle = watermark.color || '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(watermark.text, x + padX, y + boxHeight / 2);
    ctx.restore();
  }

  function toBlob(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Failed to render image'))), 'image/png');
    });
  }

  async function loadBitmap(dataUrl) {
    const blob = await (await fetch(dataUrl)).blob();
    return createImageBitmap(blob);
  }

  async function renderPoster(img, config, meta, watermark) {
    const template = TEMPLATES.find((item) => item.id === config.templateId);
    if (!template) throw new Error('Unknown template');

    const canvas = document.createElement('canvas');
    canvas.width = template.width;
    canvas.height = template.height;
    const ctx = canvas.getContext('2d');

    // 水印已占位时不再画品牌行，避免两个角标叠在同一角落
    const watermarkOn = !!(watermark && watermark.enabled && watermark.text);
    const effective = watermarkOn ? { ...config, showBrand: false } : config;

    paintBackground(ctx, template, effective);
    const { bottomY, fullBleed } = paintScreenshot(ctx, img, template, effective);

    if (template.id === 'twitter-card' || template.id === 'facebook-ad' || fullBleed) {
      paintHorizontalOverlay(ctx, template, effective, meta);
    } else if (template.id === 'instagram-product' || template.id === 'instagram-story') {
      paintInstagramInfoCard(ctx, template, effective, meta, bottomY);
    } else {
      paintInfoOverlay(ctx, template, effective, meta, bottomY);
    }

    paintWatermark(ctx, template.width, template.height, watermark);
    return toBlob(canvas);
  }

  async function renderOriginal(img, watermark) {
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    paintWatermark(ctx, img.width, img.height, watermark);
    return toBlob(canvas);
  }

  return { TEMPLATES, DEFAULT_CONFIG, loadBitmap, renderPoster, renderOriginal };
})();
