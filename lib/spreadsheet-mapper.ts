import * as XLSX from 'xlsx';

export const FIELD_MATCHERS: Record<string, string[]> = {
  id: ['id', 'itemid', 'dbid'],
  stockCode: [
    'stockcode', 'stockno', 'stockid', 'sku', 'itemcode', 'itemno',
    'barcode', 'barcode1', 'barcodeno', 'productid'
  ],
  code1: [
    'newcodegenerated', 'newcode', 'code1', 'altcode',
    'friendlycode', 'itemalias', 'code'
  ],
  productCode: [
    'designnumber', 'designno', 'designnum', 'productcode',
    'styleno', 'stylecode', 'modelno', 'itemdesign', 'design'
  ],
  productName: [
    'productname', 'itemname', 'producttitle', 'articlename',
    'title', 'name', 'itemdescription'
  ],
  length_Size: [
    'lengthsize', 'sizes', 'size', 'dimensions', 'dimension'
  ],
  quantity: [
    'qty', 'quantity', 'stockqty', 'totalqty', 'pieces', 'pcs',
    'units', 'stock', 'inventory'
  ],
  dealerPrice: [
    'dealerprice', 'wholesaleprice', 'dealerrate', 'wholesalerate',
    'dealeramt', 'wholesaleamt', 'wholesaledealer', 'dealerwholesale',
    'b2bprice', 'tradeprice', 'dealer', 'wholesale', 'dp', 'wp'
  ],
  retailPrice: [
    'retailprice', 'retailrate', 'retailmrp', 'retailamt', 'retailamount',
    'mrpprice', 'mrprate', 'mrp', 'sellingprice', 'sellingrate',
    'saleprice', 'salesprice', 'salerate', 'customerprice', 'listprice',
    'rsp', 'retail', 'sp', 'price'
  ],
  unitPrice: [
    'unitprice', 'costprice', 'purchaseprice', 'buyingprice',
    'baseprice', 'costrate', 'cost', 'cp'
  ],
  color: [
    'colour', 'color', 'colorname', 'shade', 'colors', 'colours'
  ],
  clothType: [
    'fabric', 'clothtype', 'fabrictype', 'material', 'quality'
  ],
  embroideryType: [
    'embroiderytype', 'embroidery', 'worktype', 'work'
  ],
  cutStyle: [
    'cutstyle', 'pattern', 'style'
  ],
  border: [
    'border', 'bordertype', 'borderdetails'
  ],
  kurtaLength: [
    'kurtalength', 'toplength'
  ],
  pantStyle: [
    'pantstyle', 'bottomstyle'
  ],
  location: [
    'location', 'rack', 'shelf', 'bin', 'store', 'godown'
  ],
  productDescription: [
    'productdescriptiontobeusedforfurthergenerationsofcaptions',
    'productdescription', 'description', 'desc', 'details', 'about'
  ],
  whatsappRetail: ['whatsappretail'],
  whatsappWholesale: ['whatsappwholesale'],
  instagramCaption: ['instagramcaptionand', 'instagramcaption'],
  facebookCaption: ['facebookcaptionandtags', 'facebookcaption'],
  shopifyTitle: ['shopifytitleanddescripton', 'shopifytitleanddescription', 'shopifytitle'],
  whatsappCatalogueTitle: ['whatsappcatalougetitleanddescription', 'whatsappcataloguetitleanddescription', 'whatsappcataloguetitle'],
};

export function normalizeKey(str: any): string {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/\((?:inr|rs\.?|usd|₹|\$)\)/gi, '')
    .replace(/[\s_\-#.:/\\()₹$*]+/g, '');
}

const EXACT_HEADER_INDEX = (() => {
  const index = new Map<string, { field: string; rank: number }>();
  for (const [field, keywords] of Object.entries(FIELD_MATCHERS)) {
    keywords.forEach((kw, rank) => {
      const cleanKw = normalizeKey(kw);
      if (cleanKw && !index.has(cleanKw)) {
        index.set(cleanKw, { field, rank });
      }
    });
  }
  return index;
})();

function resolveHeaderMatch(colName: string): { field: string; rank: number } | null {
  const norm = normalizeKey(colName);
  if (!norm) return null;

  const exact = EXACT_HEADER_INDEX.get(norm);
  if (exact) return exact;

  // Handle SheetJS duplicate-header suffixes like "RetailPrice_1" or "Dealer Price 2"
  const dedupedRaw = String(colName || '').replace(/[\s_.-]+\d+$/, '');
  const dedupedNorm = normalizeKey(dedupedRaw);
  if (dedupedNorm && dedupedNorm !== norm) {
    const suffixMatch = EXACT_HEADER_INDEX.get(dedupedNorm);
    if (suffixMatch) return { field: suffixMatch.field, rank: suffixMatch.rank + 100 };
  }

  // Token fallback for compound price headers without cross-contaminating Retail vs Dealer vs Cost
  const words = String(colName || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  const isCopyColumn =
    words.includes('whatsapp') ||
    words.includes('caption') ||
    words.includes('title') ||
    words.includes('description');

  if (!isCopyColumn && words.some(w => w === 'price' || w === 'rate' || w === 'mrp' || w === 'amt' || w === 'amount')) {
    const hasRetail = words.some(w => w === 'retail' || w === 'mrp' || w === 'selling' || w === 'sale' || w === 'sales' || w === 'customer' || w === 'b2c' || w === 'list');
    const hasDealer = words.some(w => w === 'dealer' || w === 'wholesale' || w === 'trade' || w === 'b2b');
    const hasCost = words.some(w => w === 'cost' || w === 'purchase' || w === 'buying' || w === 'unit' || w === 'base');

    if (hasRetail && !hasDealer && !hasCost) return { field: 'retailPrice', rank: 200 };
    if (hasDealer && !hasRetail && !hasCost) return { field: 'dealerPrice', rank: 200 };
    if (hasCost && !hasRetail && !hasDealer) return { field: 'unitPrice', rank: 200 };
  }

  return null;
}

export function parseNumeric(val: any): number | null {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  const str = String(val).trim();
  if (!str || str === '-' || str === '--' || /^n\/?a$/i.test(str)) return null;
  const cleaned = str.replace(/,/g, '').replace(/([a-z])\./gi, '$1');
  const match = cleaned.match(/-?\d+(?:\.\d+)?|\.\d+/);
  if (!match) return null;
  const num = parseFloat(match[0]);
  return Number.isFinite(num) ? num : null;
}

export function parseInteger(val: any, fallback = 0): number {
  const num = parseNumeric(val);
  return num !== null ? Math.round(num) : fallback;
}

/**
 * Scans up to the first 25 rows of a worksheet to detect the true header row
 * using best distinct field match count, skipping blank lines or report banners.
 */
export function parseSheetSmart(sheet: XLSX.WorkSheet): Record<string, any>[] {
  const rawRows: any[][] = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  if (!rawRows || rawRows.length === 0) return [];

  let headerRowIdx = 0;
  let bestScore = -1;

  for (let i = 0; i < Math.min(rawRows.length, 25); i++) {
    const row = rawRows[i];
    if (!Array.isArray(row)) continue;
    const matchedFields = new Set<string>();
    for (const cell of row) {
      const m = resolveHeaderMatch(String(cell || ''));
      if (m) matchedFields.add(m.field);
    }
    const score = matchedFields.size;
    if (score >= 2 && score > bestScore) {
      bestScore = score;
      headerRowIdx = i;
    }
  }

  return XLSX.utils.sheet_to_json(sheet, { range: headerRowIdx, defval: '' });
}

export interface MappedProduct {
  id?: string | null;
  stockCode: string;
  code1: string | null;
  productCode: string | null;
  productName: string;
  productDescription: string | null;
  color: string | null;
  clothType: string | null;
  unitPrice: number | null;
  retailPrice: number | null;
  dealerPrice: number | null;
  quantity: number;
  length_Size: string | null;
  location: string | null;
  embroideryType: string | null;
  cutStyle: string | null;
  border: string | null;
  kurtaLength: string | null;
  pantStyle: string | null;
  whatsappRetail: string | null;
  whatsappWholesale: string | null;
  instagramCaption: string | null;
  facebookCaption: string | null;
  shopifyTitle: string | null;
  whatsappCatalogueTitle: string | null;
  sizeInventory?: Record<string, any> | null;
  presentFields?: string[];
}

/**
 * Normalizes a raw spreadsheet row into a typed product payload.
 * Header priority is evaluated strictly by header name & specificity so
 * changing Excel column order never shifts Retail Price into Dealer Price.
 */
export function mapSpreadsheetRow(row: Record<string, any>): MappedProduct {
  const mapped: Record<string, any> = {};
  const mappedRanks: Record<string, number> = {};
  const presentFieldsSet = new Set<string>();

  for (const [colName, val] of Object.entries(row)) {
    const match = resolveHeaderMatch(colName);
    if (!match) continue;
    presentFieldsSet.add(match.field);

    if (val === '' || val === undefined || val === null) continue;
    const prevRank = mappedRanks[match.field];
    if (prevRank === undefined || match.rank < prevRank) {
      mapped[match.field] = val;
      mappedRanks[match.field] = match.rank;
    }
  }

  // Stock code fallback resolution
  const rawStock = mapped.stockCode ? String(mapped.stockCode).trim() : '';
  const rawCode1 = mapped.code1 ? String(mapped.code1).trim() : '';
  const rawProdCode = mapped.productCode ? String(mapped.productCode).trim() : '';

  let stockCode = rawStock;
  if (!stockCode || stockCode === '0' || stockCode === '-') {
    stockCode = rawCode1 || rawProdCode;
  }

  const title = mapped.productName
    ? String(mapped.productName).trim().substring(0, 120)
    : mapped.productDescription
      ? String(mapped.productDescription).trim().substring(0, 80)
      : stockCode ? `Product ${stockCode}` : '';

  return {
    id: mapped.id ? String(mapped.id).trim() : null,
    stockCode,
    code1: rawCode1 || null,
    productCode: rawProdCode || null,
    productName: title,
    productDescription: mapped.productDescription ? String(mapped.productDescription) : null,
    color: mapped.color ? String(mapped.color) : null,
    clothType: mapped.clothType ? String(mapped.clothType) : null,
    unitPrice: parseNumeric(mapped.unitPrice),
    retailPrice: parseNumeric(mapped.retailPrice),
    dealerPrice: parseNumeric(mapped.dealerPrice),
    quantity: parseInteger(mapped.quantity, 0),
    length_Size: mapped.length_Size ? String(mapped.length_Size) : null,
    location: mapped.location ? String(mapped.location) : null,
    embroideryType: mapped.embroideryType ? String(mapped.embroideryType) : null,
    cutStyle: mapped.cutStyle ? String(mapped.cutStyle) : null,
    border: mapped.border ? String(mapped.border) : null,
    kurtaLength: mapped.kurtaLength ? String(mapped.kurtaLength) : null,
    pantStyle: mapped.pantStyle ? String(mapped.pantStyle) : null,
    whatsappRetail: mapped.whatsappRetail ? String(mapped.whatsappRetail) : null,
    whatsappWholesale: mapped.whatsappWholesale ? String(mapped.whatsappWholesale) : null,
    instagramCaption: mapped.instagramCaption ? String(mapped.instagramCaption) : null,
    facebookCaption: mapped.facebookCaption ? String(mapped.facebookCaption) : null,
    shopifyTitle: mapped.shopifyTitle ? String(mapped.shopifyTitle) : null,
    whatsappCatalogueTitle: mapped.whatsappCatalogueTitle ? String(mapped.whatsappCatalogueTitle) : null,
    presentFields: Array.from(presentFieldsSet),
  };
}
