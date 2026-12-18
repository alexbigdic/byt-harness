export interface PptxBullet {
  text: string;
  /** Nesting depth, 0-based. Deeper levels are indented. */
  level?: number;
  /** Render this bullet in bold. */
  bold?: boolean;
  /** External hyperlink applied to the bullet text. */
  link?: string;
}

export interface PptxTable {
  rows: string[][];
  /** Render the first row with a shaded background and bold text. */
  header?: boolean;
}

export interface PptxImage {
  data: Buffer;
  extension: "png" | "jpeg" | "gif";
  /** Position and size in inches. */
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  alt?: string;
}

export interface PptxChart {
  type: "bar" | "line" | "pie";
  title?: string;
  seriesName?: string;
  categories: string[];
  values: number[];
}

export interface PptxSlideInput {
  title: string;
  /** Optional subtitle rendered beneath the title. */
  subtitle?: string;
  /** Bullets as plain strings or structured objects (with level/bold). */
  bullets?: Array<string | PptxBullet>;
  /** Optional table rendered beneath the bullets. */
  table?: PptxTable;
  /** Images placed on the slide (inches, optional). */
  images?: PptxImage[];
  /** One simple chart rendered on the slide. */
  chart?: PptxChart;
  /** Speaker notes (not visible on the slide). */
  notes?: string;
}

export interface PptxTheme {
  headingFont?: string;
  bodyFont?: string;
  /** RRGGBB color for slide titles. */
  accentColor?: string;
}

export interface PptxInput {
  slides: PptxSlideInput[];
  theme?: PptxTheme;
}

const MAX_SLIDES = 100;
const MAX_BULLETS = 20;
const MAX_TITLE_CHARS = 500;
const MAX_BULLET_CHARS = 4000;
const MAX_TABLE_ROWS = 30;
const MAX_TABLE_COLUMNS = 12;

interface PptxSlideLike {
  addText(text: string | unknown[], options?: Record<string, unknown>): unknown;
  addTable(rows: unknown[], options?: Record<string, unknown>): unknown;
  addNotes(notes: string): unknown;
  addImage(options: Record<string, unknown>): unknown;
  addChart(type: string, data: unknown[], options?: Record<string, unknown>): unknown;
}

interface PptxInstanceLike {
  layout: string;
  author: string;
  subject: string;
  theme?: { headFontFace?: string; bodyFontFace?: string };
  ChartType: Record<string, string>;
  addSlide(): PptxSlideLike;
  write(options: { outputType: "nodebuffer" }): Promise<unknown>;
}

/** Build a wide-screen deck with titles, bullets, tables and speaker notes. */
export async function buildPptx(input: PptxInput): Promise<Buffer> {
  if (input.slides.length === 0) throw new Error("PPTX needs at least one slide");
  if (input.slides.length > MAX_SLIDES) throw new Error(`PPTX slide limit is ${MAX_SLIDES}`);

  const { default: PptxGenJSImport } = await import("pptxgenjs");
  const PptxGenJS = PptxGenJSImport as unknown as new () => PptxInstanceLike;
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE";
  pptx.author = "byt-harness";
  pptx.subject = "Created by byt-harness";
  if (input.theme?.headingFont) {
    pptx.theme = {
      headFontFace: input.theme.headingFont,
      bodyFontFace: input.theme.bodyFont ?? input.theme.headingFont,
    };
  }

  for (const [index, item] of input.slides.entries()) {
    const title = item.title.trim();
    if (!title) throw new Error(`Slide ${index + 1} needs a title`);
    if (title.length > MAX_TITLE_CHARS) throw new Error(`Slide ${index + 1} title is too long`);
    if (item.subtitle && item.subtitle.length > MAX_TITLE_CHARS) {
      throw new Error(`Slide ${index + 1} subtitle is too long`);
    }
    const bullets = item.bullets ?? [];
    if (bullets.length > MAX_BULLETS) throw new Error(`Slide ${index + 1} has too many bullets`);
    if (item.table) validateTable(item.table, index + 1);

    const slide = pptx.addSlide();
    slide.addText(title, {
      x: 0.6,
      y: 0.45,
      w: 11.3,
      h: 0.9,
      fontSize: 28,
      bold: true,
      color: input.theme?.accentColor ?? "1F2937",
      breakLine: false,
    });
    if (item.subtitle) {
      slide.addText(item.subtitle, {
        x: 0.6,
        y: 1.3,
        w: 11.3,
        h: 0.5,
        fontSize: 16,
        color: "64748B",
        breakLine: false,
      });
    }

    const bodyStart = item.subtitle ? 1.9 : 1.6;
    if (bullets.length > 0) {
      const body = bullets.map((entry) => {
        const bullet: PptxBullet = typeof entry === "string" ? { text: entry } : entry;
        if (bullet.text.length > MAX_BULLET_CHARS) {
          throw new Error(`Slide ${index + 1} bullet is too long`);
        }
        const level = Math.max(0, Math.min(4, bullet.level ?? 0));
        return {
          text: bullet.text,
          options: {
            bullet: true,
            breakLine: true,
            indentLevel: level,
            fontSize: 18 - level * 2,
            bold: bullet.bold === true,
            ...(bullet.link ? { hyperlink: { url: bullet.link } } : {}),
          },
        };
      });
      const bodyHeight = item.table ? Math.max(1.4, 3.2 - bullets.length * 0.05) : 4.6;
      slide.addText(body, {
        x: 0.8,
        y: bodyStart,
        w: 11,
        h: bodyHeight,
        color: "334155",
        breakLine: false,
      });
    }

    if (item.table) {
      const rows = item.table.rows.map((row, rowIndex) =>
        row.map((cell) => ({
          text: cell,
          options: {
            bold: item.table!.header === true && rowIndex === 0,
            fill: item.table!.header === true && rowIndex === 0 ? "E2E8F0" : "FFFFFF",
            fontSize: 14,
          },
        })),
      );
      slide.addTable(rows, {
        x: 0.8,
        y: item.table.rows.length > 8 ? 3.7 : 4.2,
        w: 11,
        border: { type: "solid", color: "CBD5E1", pt: 1 },
      });
    }

    if (item.chart) {
      const chart = item.chart;
      validateChart(chart, index + 1);
      const chartY = item.table ? 5.2 : 4.0;
      const chartType = pptx.ChartType[chart.type] ?? pptx.ChartType.bar ?? "bar";
      slide.addChart(
        chartType,
        [
          {
            name: chart.seriesName ?? "Series 1",
            labels: chart.categories,
            values: chart.values,
          },
        ],
        {
          x: 0.8,
          y: chartY,
          w: 11,
          h: item.table ? 1.8 : 3,
          ...(chart.title ? { showTitle: true, title: chart.title } : {}),
        },
      );
    }

    for (const [imageIndex, image] of (item.images ?? []).entries()) {
      const hasBody = bullets.length > 0 || item.table !== undefined || item.chart !== undefined;
      const defaults = hasBody
        ? { x: 7.9, y: bodyStart + imageIndex * 2.6, w: 3.5, h: 2.3 }
        : { x: 3.4, y: 2.4, w: 6, h: 3.6 };
      slide.addImage({
        data: `${image.extension === "jpeg" ? "image/jpeg" : `image/${image.extension}`};base64,${image.data.toString("base64")}`,
        x: image.x ?? defaults.x,
        y: image.y ?? defaults.y,
        w: image.w ?? defaults.w,
        h: image.h ?? defaults.h,
        ...(image.alt ? { altText: image.alt } : {}),
      });
    }

    if (item.notes) slide.addNotes(item.notes);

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

function validateChart(chart: PptxChart, slideNumber: number): void {
  if (chart.categories.length === 0 || chart.categories.length > 50) {
    throw new Error(`Slide ${slideNumber} chart needs 1-50 categories`);
  }
  if (chart.categories.length !== chart.values.length) {
    throw new Error(`Slide ${slideNumber} chart categories and values must have the same length`);
  }
  if (chart.values.some((value) => !Number.isFinite(value))) {
    throw new Error(`Slide ${slideNumber} chart values must be finite numbers`);
  }
}

function validateTable(table: PptxTable, slideNumber: number): void {
  if (table.rows.length === 0 || table.rows.length > MAX_TABLE_ROWS) {
    throw new Error(`Slide ${slideNumber} table row count must be 1-${MAX_TABLE_ROWS}`);
  }
  const columns = Math.max(...table.rows.map((row) => row.length));
  if (columns === 0 || columns > MAX_TABLE_COLUMNS) {
    throw new Error(`Slide ${slideNumber} table column count must be 1-${MAX_TABLE_COLUMNS}`);
  }
}
