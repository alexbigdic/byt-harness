export interface PptxSlideInput {
  title: string;
  bullets?: string[];
}

export interface PptxInput {
  slides: PptxSlideInput[];
}

const MAX_SLIDES = 100;
const MAX_BULLETS = 20;
const MAX_TITLE_CHARS = 500;
const MAX_BULLET_CHARS = 4000;

interface PptxSlideLike {
  addText(text: string | unknown[], options?: Record<string, unknown>): unknown;
}

interface PptxInstanceLike {
  layout: string;
  author: string;
  subject: string;
  addSlide(): PptxSlideLike;
  write(options: { outputType: "nodebuffer" }): Promise<unknown>;
}

/** Build a simple wide-screen deck with one title and an optional bullet body per slide. */
export async function buildPptx(input: PptxInput): Promise<Buffer> {
  if (input.slides.length === 0) throw new Error("PPTX needs at least one slide");
  if (input.slides.length > MAX_SLIDES) throw new Error(`PPTX slide limit is ${MAX_SLIDES}`);

  const { default: PptxGenJSImport } = await import("pptxgenjs");
  const PptxGenJS = PptxGenJSImport as unknown as new () => PptxInstanceLike;
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE";
  pptx.author = "byt-harness";
  pptx.subject = "Created by byt-harness";

  for (const [index, item] of input.slides.entries()) {
    const title = item.title.trim();
    if (!title) throw new Error(`Slide ${index + 1} needs a title`);
    if (title.length > MAX_TITLE_CHARS) throw new Error(`Slide ${index + 1} title is too long`);
    const bullets = item.bullets ?? [];
    if (bullets.length > MAX_BULLETS) throw new Error(`Slide ${index + 1} has too many bullets`);
    for (const bullet of bullets) {
      if (bullet.length > MAX_BULLET_CHARS) throw new Error(`Slide ${index + 1} bullet is too long`);
    }

    const slide = pptx.addSlide();
    slide.addText(title, {
      x: 0.6,
      y: 0.45,
      w: 11.3,
      h: 0.9,
      fontSize: 28,
      bold: true,
      color: "1F2937",
      breakLine: false,
    });
    if (bullets.length > 0) {
      slide.addText(
        bullets.map((text) => ({
          text,
          options: { bullet: true, breakLine: true },
        })),
        {
          x: 0.8,
          y: 1.6,
          w: 11,
          h: 4.6,
          fontSize: 18,
          color: "334155",
          breakLine: false,
        },
      );
    }
    slide.addText(`${index + 1} / ${input.slides.length}`, {
      x: 11.4,
      y: 7.05,
      w: 1.2,
      h: 0.3,
      fontSize: 10,
      color: "94A3B8",
      align: "right",
    });
  }

  const data = await pptx.write({ outputType: "nodebuffer" });
  if (!Buffer.isBuffer(data)) throw new Error("PPTX writer returned an unexpected buffer");
  return data;
}
