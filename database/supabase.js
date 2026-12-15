/**
 * Aashvi Hub - Supabase Cloud Database Client
 * Uses native fetch (Node 18+) against Supabase PostgREST API.
 */

const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY || '';

const isConfigured = () => Boolean(SUPABASE_URL && SUPABASE_KEY);

// Always ensure password hashes use bcrypt before persisting to Supabase
function ensureBcryptHash(passwordOrHash) {
  const val = String(passwordOrHash || '');
  if (!val) throw new Error('Password cannot be empty');
  if (/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(val)) return val;
  return bcrypt.hashSync(val, 10);
}

// Strip PostgREST filter metacharacters to prevent query filter manipulation
function cleanFilterToken(v) {
  return String(v || '').replace(/[,().*"'\\]/g, '').trim();
}

const SUBCAT_CAT_MAP = {
  1: { category_id: 1, category: 'Foods', subcategory: 'Jams' },
  2: { category_id: 1, category: 'Foods', subcategory: 'Biscuits' },
  3: { category_id: 1, category: 'Foods', subcategory: 'Namkeens' },
  4: { category_id: 1, category: 'Foods', subcategory: 'Handmade Chocolates' },
  5: { category_id: 2, category: 'Masale & Spices', subcategory: 'Chai Masala' },
  6: { category_id: 2, category: 'Masale & Spices', subcategory: 'Chaat Masala' },
  7: { category_id: 2, category: 'Masale & Spices', subcategory: 'Garam Masala' },
  8: { category_id: 2, category: 'Masale & Spices', subcategory: 'Sabzi & Curry Masale' },
  9: { category_id: 3, category: 'Clothes', subcategory: 'Men' },
  10: { category_id: 3, category: 'Clothes', subcategory: 'Women' },
  11: { category_id: 3, category: 'Clothes', subcategory: 'Boys' },
  12: { category_id: 3, category: 'Clothes', subcategory: 'Girls' },
  13: { category_id: 4, category: 'Electric Parts', subcategory: 'Cables & Chargers' },
  14: { category_id: 4, category: 'Electric Parts', subcategory: 'Switches & Sockets' },
  15: { category_id: 4, category: 'Electric Parts', subcategory: 'LED Lights & Bulbs' },
  16: { category_id: 4, category: 'Electric Parts', subcategory: 'Tools & Components' },
  17: { category_id: 5, category: 'Fresh Vegetables', subcategory: 'Daily Fresh Vegetables' },
  18: { category_id: 5, category: 'Fresh Vegetables', subcategory: 'Leafy Greens' },
  19: { category_id: 5, category: 'Fresh Vegetables', subcategory: 'Seasonal & Salad Veggies' }
};

async function sbFetch(path, options = {}) {
  if (!isConfigured()) {
    throw new Error('Supabase is not configured. Set SUPABASE_URL and SUPABASE_KEY in .env');
  }
  const url = `${SUPABASE_URL}/rest/v1${path.startsWith('/') ? path : '/' + path}`;
  const headers = {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    'Content-Type': 'application/json',
    Prefer: options.prefer || 'return=representation',
    ...(options.headers || {})
  };
  const response = await fetch(url, {
    method: options.method || 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  if (!response.ok) {
    const errorText = await response.text();
    let parsed;
    try { parsed = JSON.parse(errorText); } catch { }
    const msg = parsed?.message || parsed?.hint || parsed?.details || errorText || `Supabase HTTP ${response.status}`;
    const err = new Error(msg);
    err.status = response.status;
    throw err;
  }
  const text = await response.text();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

const supabaseDb = {
  isConfigured,

  async ping() {
    if (!isConfigured()) return false;
    try { await sbFetch('/settings?select=k&limit=1'); return true; }
    catch { return false; }
  },

  async getSettings() {
    try {
      const rows = await sbFetch('/settings?select=*');
      const s = {};
      for (const r of (rows || [])) s[r.k] = r.v;
      return s;
    } catch (e) {
      console.error('[Supabase] getSettings error:', e.message);
      return null;
    }
  },

  async setSetting(k, v) {
    return sbFetch('/settings', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: { k, v: String(v) }
    });
  },

  async getCatalog() {
    try {
      const [cats, subs] = await Promise.all([
        sbFetch('/categories?select=*&is_available=eq.true&order=sort_order.asc,id.asc'),
        sbFetch('/subcategories?select=*&is_available=eq.true&order=id.asc')
      ]);
      return (cats || []).map(c => ({ ...c, subs: (subs || []).filter(s => String(s.category_id) === String(c.id)) }));
    } catch (e) {
      console.error('[Supabase] getCatalog error:', e.message);
      return null;
    }
  },

  // Helper: Parse Size/Variant & Stock Matrix safely from existing product details
  parseProductVariants(p) {
    if (!p) return null;
    let variants = [];
    let colors = Array.isArray(p.colors) ? p.colors : [];
    let sizes = Array.isArray(p.sizes) ? p.sizes : [];
    let detailsText = p.details || '';
    let categoryId = p.category_id ? Number(p.category_id) : null;
    let subcategoryId = p.subcategory_id ? Number(p.subcategory_id) : (p.sub_category_id ? Number(p.sub_category_id) : null);
    let categoryName = p.category || '';
    let subcategoryName = p.subcategory || p.sub_category || '';

    if (typeof p.details === 'string' && p.details.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(p.details);
        if (parsed && typeof parsed === 'object') {
          if (Array.isArray(parsed.variants)) variants = parsed.variants;
          if (Array.isArray(parsed.colors) && !colors.length) colors = parsed.colors;
          if (Array.isArray(parsed.sizes) && !sizes.length) sizes = parsed.sizes;
          if (parsed.detailsText !== undefined) detailsText = parsed.detailsText;
          if (parsed.category_id !== undefined && !categoryId) categoryId = Number(parsed.category_id);
          if (parsed.subcategory_id !== undefined && !subcategoryId) subcategoryId = Number(parsed.subcategory_id);
          if (parsed.category !== undefined && !categoryName) categoryName = parsed.category;
          if (parsed.subcategory !== undefined && !subcategoryName) subcategoryName = parsed.subcategory;
        }
      } catch (e) {
        // Fallback to raw string
      }
    } else if (p.variants && Array.isArray(p.variants)) {
      variants = p.variants;
    }

    // Auto-map category from subcategory if missing
    if (subcategoryId && SUBCAT_CAT_MAP[subcategoryId]) {
      const mapInfo = SUBCAT_CAT_MAP[subcategoryId];
      if (!categoryId) categoryId = mapInfo.category_id;
      if (!categoryName) categoryName = mapInfo.category;
      if (!subcategoryName) subcategoryName = mapInfo.subcategory;
    }

    // Default variant if none explicitly defined
    if (!variants || variants.length === 0) {
      variants = [{
        size: p.unit || 'Standard',
        color: (colors && colors[0]) || 'Default',
        name: p.unit || 'Standard',
        stock: Math.max(0, Number(p.stock || 0)),
        price: Number(p.price || 0)
      }];
    }

    // Ensure valid variants with size, color, stock, and price
    variants = variants.map(v => {
      let vName = String(v.name || v.size || 'Standard').trim();
      let vSize = String(v.size || (vName.includes(' - ') ? vName.split(' - ')[0] : vName) || 'Standard').trim();
      let vColor = String(v.color || (vName.includes(' - ') ? vName.split(' - ')[1] : 'Default')).trim() || 'Default';
      let vStock = Math.max(0, parseInt(v.stock, 10) || 0);
      let vPrice = v.price !== undefined && !isNaN(Number(v.price)) && Number(v.price) > 0 ? Number(v.price) : Number(p.price || 0);
      return {
        size: vSize,
        color: vColor,
        name: vSize + (vColor.toLowerCase() !== 'default' ? ` - ${vColor}` : ''),
        stock: vStock,
        price: vPrice
      };
    });

    // Populate distinct sizes and colors
    if (!sizes.length) {
      sizes = [...new Set(variants.map(v => v.size).filter(Boolean))];
    }
    if (!colors.length) {
      colors = [...new Set(variants.map(v => v.color).filter(c => c && c.toLowerCase() !== 'default'))];
    }

    const totalStock = variants.reduce((sum, v) => sum + v.stock, 0);

    return {
      ...p,
      details: detailsText,
      category_id: categoryId,
      subcategory_id: subcategoryId,
      category: categoryName,
      subcategory: subcategoryName,
      colors,
      sizes,
      variants,
      stock: totalStock,
      available: Boolean(p.is_available && totalStock > 0),
      mrp: Number(p.mrp || p.price || 0),
      price: Number(p.price || 0)
    };
  },

  // Helper: Encode Variant Matrix & Category safely into existing details text field (zero SQL migration needed)
  encodeProductDetails(detailsText, variants, categoryId, colors, subcategoryId, categoryName, subcategoryName, sizes) {
    const cleanVariants = Array.isArray(variants) ? variants.map(v => {
      let vName = String(v.name || v.size || 'Standard').trim();
      let vSize = String(v.size || (vName.includes(' - ') ? vName.split(' - ')[0] : vName) || 'Standard').trim();
      let vColor = String(v.color || (vName.includes(' - ') ? vName.split(' - ')[1] : 'Default')).trim() || 'Default';
      return {
        size: vSize,
        color: vColor,
        name: vSize + (vColor.toLowerCase() !== 'default' ? ` - ${vColor}` : ''),
        price: v.price !== undefined && !isNaN(Number(v.price)) && Number(v.price) > 0 ? Number(v.price) : undefined,
        stock: Math.max(0, parseInt(v.stock, 10) || 0)
      };
    }).filter(v => v.size || v.name) : [];

    const cleanColors = Array.isArray(colors) ? colors.map(c => String(c).trim()).filter(Boolean) : [];
    const cleanSizes = Array.isArray(sizes) ? sizes.map(s => String(s).trim()).filter(Boolean) : [...new Set(cleanVariants.map(v => v.size))];

    return JSON.stringify({
      detailsText: String(detailsText || '').trim(),
      variants: cleanVariants,
      colors: cleanColors,
      sizes: cleanSizes,
      category_id: categoryId ? Number(categoryId) : null,
      subcategory_id: subcategoryId ? Number(subcategoryId) : null,
      category: categoryName || '',
      subcategory: subcategoryName || ''
    });
  },

  async getProducts({ cat, sub, q } = {}) {
    try {
      let query = '/products?select=*&is_available=eq.true&order=id.asc&limit=300';
      const rows = await sbFetch(query);
      if (!rows) return [];
      let list = rows.map(p => this.parseProductVariants(p));

      // Robust Subcategory & Category filtering
      if (sub) {
        const targetSub = String(sub).trim().toLowerCase();
        list = list.filter(p => {
          return String(p.subcategory_id) === String(sub) ||
                 String(p.sub_category_id) === String(sub) ||
                 (p.subcategory && String(p.subcategory).toLowerCase() === targetSub) ||
                 (p.sub_category && String(p.sub_category).toLowerCase() === targetSub);
        });
      } else if (cat) {
        const targetCat = String(cat).trim().toLowerCase();
        // Get all subcategory IDs for this category
        let allowedSubIds = [];
        try {
          const subs = await sbFetch(`/subcategories?select=id&category_id=eq.${encodeURIComponent(cat)}`);
          allowedSubIds = (subs || []).map(s => String(s.id));
        } catch (_) {}

        list = list.filter(p => {
          if (p.category_id && String(p.category_id) === String(cat)) return true;
          if (p.category && String(p.category).toLowerCase() === targetCat) return true;
          if (allowedSubIds.length && allowedSubIds.includes(String(p.subcategory_id))) return true;
          return false;
        });
      }

      if (q) {
        const term = String(q).trim().toLowerCase();
        list = list.filter(p =>
          (p.name && p.name.toLowerCase().includes(term)) ||
          (p.description && p.description.toLowerCase().includes(term)) ||
          (p.unit && p.unit.toLowerCase().includes(term)) ||
          (p.subcategory && p.subcategory.toLowerCase().includes(term))
        );
      }

      return list;
    } catch (e) {
      console.error('[Supabase] getProducts error:', e.message);
      return null;
    }
  },

  async getProductById(id) {
    const rows = await sbFetch(`/products?select=*&id=eq.${encodeURIComponent(id)}&limit=1`);
    return rows && rows[0] ? this.parseProductVariants(rows[0]) : null;
  },

  // Product CRUD in Supabase with Variant Support (Only sending valid table columns)
  async addProduct(prod) {
    const cleanVariants = Array.isArray(prod.variants) && prod.variants.length > 0
      ? prod.variants.map(v => {
          let vName = String(v.name || v.size || 'Standard').trim();
          let vSize = String(v.size || (vName.includes(' - ') ? vName.split(' - ')[0] : vName) || 'Standard').trim();
          let vColor = String(v.color || (vName.includes(' - ') ? vName.split(' - ')[1] : 'Default')).trim() || 'Default';
          return {
            size: vSize,
            color: vColor,
            name: vSize + (vColor.toLowerCase() !== 'default' ? ` - ${vColor}` : ''),
            price: v.price !== undefined ? Number(v.price) : undefined,
            stock: Math.max(0, parseInt(v.stock, 10) || 0)
          };
        })
      : [{
          size: prod.unit || 'Standard',
          color: (prod.colors && prod.colors[0]) || 'Default',
          name: prod.unit || 'Standard',
          stock: Math.max(0, parseInt(prod.stock, 10) || 50)
        }];

    const totalStock = cleanVariants.reduce((s, v) => s + v.stock, 0);
    const subId = Number(prod.subcategory_id) || (prod.category_id === 3 ? 10 : 1);
    const catId = Number(prod.category_id) || (SUBCAT_CAT_MAP[subId] ? SUBCAT_CAT_MAP[subId].category_id : null);
    const catName = prod.category || (SUBCAT_CAT_MAP[subId] ? SUBCAT_CAT_MAP[subId].category : '');
    const subName = prod.subcategory || (SUBCAT_CAT_MAP[subId] ? SUBCAT_CAT_MAP[subId].subcategory : '');

    const encodedDetails = this.encodeProductDetails(
      prod.details || prod.description,
      cleanVariants,
      catId,
      prod.colors,
      subId,
      catName,
      subName,
      prod.sizes
    );

    // Only send valid table columns that exist in public.products
    const body = {
      subcategory_id: subId,
      name: String(prod.name).trim(),
      description: String(prod.description || '').trim(),
      details: encodedDetails,
      image: String(prod.image || 'https://images.unsplash.com/photo-1549007994-cb92caebd54b?auto=format&fit=crop&w=500&q=80').trim(),
      mrp: Number(prod.mrp || prod.price),
      price: Number(prod.price),
      unit: String(prod.unit || '1 unit').trim(),
      stock: totalStock,
      is_available: totalStock > 0
    };

    const inserted = await sbFetch('/products', {
      method: 'POST',
      body
    });
    const res = Array.isArray(inserted) ? inserted[0] : inserted;
    return this.parseProductVariants(res || body);
  },

  async createProduct(prod) {
    return this.addProduct(prod);
  },

  async updateProduct(id, prod) {
    let encodedDetails = undefined;
    let totalStock = prod.stock !== undefined ? Number(prod.stock) : undefined;

    if (Array.isArray(prod.variants) || prod.colors !== undefined || prod.category_id !== undefined) {
      const cleanVariants = Array.isArray(prod.variants) ? prod.variants.map(v => {
        let vName = String(v.name || v.size || 'Standard').trim();
        let vSize = String(v.size || (vName.includes(' - ') ? vName.split(' - ')[0] : vName) || 'Standard').trim();
        let vColor = String(v.color || (vName.includes(' - ') ? vName.split(' - ')[1] : 'Default')).trim() || 'Default';
        return {
          size: vSize,
          color: vColor,
          name: vSize + (vColor.toLowerCase() !== 'default' ? ` - ${vColor}` : ''),
          price: v.price !== undefined ? Number(v.price) : undefined,
          stock: Math.max(0, parseInt(v.stock, 10) || 0)
        };
      }) : [];
      totalStock = cleanVariants.length ? cleanVariants.reduce((s, v) => s + v.stock, 0) : (prod.stock !== undefined ? Number(prod.stock) : 50);
      encodedDetails = this.encodeProductDetails(
        prod.details || prod.description,
        cleanVariants,
        prod.category_id,
        prod.colors,
        prod.subcategory_id,
        prod.category,
        prod.subcategory,
        prod.sizes
      );
    }

    // Only send valid table columns
    const body = {};
    if (prod.name) body.name = String(prod.name).trim();
    if (prod.subcategory_id) body.subcategory_id = Number(prod.subcategory_id);
    if (prod.price !== undefined) body.price = Number(prod.price);
    if (prod.mrp !== undefined) body.mrp = Number(prod.mrp);
    if (prod.unit) body.unit = String(prod.unit).trim();
    if (prod.image) body.image = String(prod.image).trim();
    if (prod.description !== undefined) body.description = String(prod.description).trim();
    if (encodedDetails !== undefined) body.details = encodedDetails;
    if (totalStock !== undefined) {
      body.stock = totalStock;
      body.is_available = totalStock > 0;
    }
    if (prod.is_available !== undefined) body.is_available = Boolean(prod.is_available);

    const updated = await sbFetch(`/products?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body
    });
    const res = Array.isArray(updated) ? updated[0] : updated;
    return this.parseProductVariants(res || { id, ...body });
  },

  async deleteProduct(id) {
    return sbFetch(`/products?id=eq.${encodeURIComponent(id)}`, {
      method: 'DELETE'
    });
  },

  // Auto-Deduct Specific Variant Stock When Order is Placed
  async deductProductStock(productId, qty, variantName, colorName, sizeName) {
    try {
      const rawRows = await sbFetch(`/products?id=eq.${encodeURIComponent(productId)}&select=*&limit=1`);
      if (!rawRows || !rawRows[0]) return false;

      const prod = this.parseProductVariants(rawRows[0]);
      const quantityToDeduct = Math.max(1, parseInt(qty, 10) || 1);
      const targetVar = String(variantName || '').trim().toLowerCase();
      const targetColor = String(colorName || '').trim().toLowerCase();
      const targetSize = String(sizeName || '').trim().toLowerCase();

      // Find matching variant by exact size + color, or variant name, or first in stock
      let matched = prod.variants.find(v => {
        const vSize = String(v.size || (v.name ? v.name.split(' - ')[0] : '')).trim().toLowerCase();
        const vColor = String(v.color || (v.name && v.name.includes(' - ') ? v.name.split(' - ')[1] : 'default')).trim().toLowerCase();
        
        if (targetSize && targetColor && targetColor !== 'default') {
          return (vSize === targetSize || v.name.toLowerCase() === targetSize) && (vColor === targetColor || v.color.toLowerCase() === targetColor);
        }
        if (targetSize) {
          return vSize === targetSize || v.name.toLowerCase() === targetSize;
        }
        if (targetColor && targetColor !== 'default') {
          return vColor === targetColor || (v.name.toLowerCase().includes(targetColor));
        }
        return v.name.toLowerCase() === targetVar || vSize === targetVar;
      });

      if (!matched && prod.variants.length > 0) {
        matched = prod.variants.find(v => v.stock > 0) || prod.variants[0];
      }

      if (matched) {
        matched.stock = Math.max(0, matched.stock - quantityToDeduct);
      }

      const newTotalStock = prod.variants.reduce((s, v) => s + v.stock, 0);
      const newDetails = this.encodeProductDetails(
        prod.details,
        prod.variants,
        prod.category_id,
        prod.colors,
        prod.subcategory_id,
        prod.category,
        prod.subcategory,
        prod.sizes
      );

      await sbFetch(`/products?id=eq.${encodeURIComponent(productId)}`, {
        method: 'PATCH',
        body: {
          stock: newTotalStock,
          is_available: newTotalStock > 0,
          details: newDetails
        }
      });
      return true;
    } catch (e) {
      console.warn(`[Supabase] deductProductStock error for product #${productId}:`, e.message);
      return false;
    }
  },

  async getCoupon(code) {
    const clean = encodeURIComponent(String(code).toUpperCase().trim());
    const rows = await sbFetch(`/offers?select=*&code=eq.${clean}&active=eq.true&limit=1`);
    return rows && rows[0] ? rows[0] : null;
  },

  async getDeliveryZone(key) {
    const rows = await sbFetch(`/delivery_zones?select=*&zone_key=eq.${encodeURIComponent(key)}&limit=1`);
    return rows && rows[0] ? rows[0] : null;
  },

  async getDeliveryZones() {
    return sbFetch('/delivery_zones?select=*&order=min_days.asc');
  },

  async updateDeliveryZone(key, data) {
    return sbFetch(`/delivery_zones?zone_key=eq.${encodeURIComponent(key)}`, {
      method: 'PATCH',
      body: data
    });
  },

  async getAdminByUsername(username) {
    const rows = await sbFetch(`/admins?username=eq.${encodeURIComponent(username)}&select=*`);
    return rows && rows[0] ? rows[0] : null;
  },

  async getActiveTheme() {
    try {
      const s = await this.getSettings();
      if (s?.theme_mode && s.theme_mode !== 'auto') {
        const rows = await sbFetch(`/themes?select=*&theme_key=eq.${encodeURIComponent(s.theme_mode)}&limit=1`);
        if (rows && rows[0]) return rows[0];
      }
      const today = new Date().toISOString().slice(0, 10);
      const activeRows = await sbFetch(`/themes?select=*&start_date=lte.${today}&end_date=gte.${today}&limit=1`);
      if (activeRows && activeRows[0]) return activeRows[0];
      const defRows = await sbFetch(`/themes?select=*&theme_key=eq.default&limit=1`);
      return defRows && defRows[0] ? defRows[0] : { theme_key: 'default', name: 'Aashvi Hub' };
    } catch (e) {
      return { theme_key: 'default', name: 'Aashvi Hub' };
    }
  },

  // ---------- New helper: create admin ----------
  async createAdmin(username, passwordOrHash) {
    const hash = ensureBcryptHash(passwordOrHash);
    return sbFetch('/admins', {
      method: 'POST',
      body: { username: String(username).trim().toLowerCase(), password_hash: hash }
    });
  },

  // ---------- Orders & Delivery PIN System ----------
  async createOrder({ customer, items, subtotal, discount, delivery_fee, total, coupon, method, etaText, deliveryPin }) {
    const pin = deliveryPin || String(crypto.randomInt(1000, 10000));
    const payMethod = String(method || 'COD').toUpperCase() === 'ONLINE' ? 'ONLINE' : 'COD';
    const payStatus = 'Pending';

    const orderPayload = {
      customer_name: customer.name,
      phone: customer.phone,
      address: customer.address,
      pincode: customer.pincode,
      subtotal: Math.max(0, Number(subtotal || 0)),
      discount: Math.max(0, Number(discount || 0)),
      delivery_fee: Math.max(0, Number(delivery_fee || 0)),
      total: Math.max(0, Number(total || 0)),
      coupon: coupon || null,
      payment_method: payMethod,
      payment_status: payStatus,
      status: 'Placed',
      order_status: 'Placed',
      delivery_pin: pin,
      eta_text: etaText || '2-4 business days'
    };

    const insertedOrders = await sbFetch('/orders', {
      method: 'POST',
      body: orderPayload
    });

    const newOrder = Array.isArray(insertedOrders) ? insertedOrders[0] : insertedOrders;
    const orderId = newOrder?.id;

    if (orderId && Array.isArray(items) && items.length > 0) {
      const orderItemsPayload = items.map(it => {
        const varLabel = it.variant ? ` (${it.variant})` : '';
        return {
          order_id: orderId,
          product_id: it.id,
          name: (it.name || `Product #${it.id}`) + varLabel,
          price: Math.max(0, Number(it.price || 0)),
          qty: Math.max(1, parseInt(it.qty, 10) || 1)
        };
      });

      await sbFetch('/order_items', {
        method: 'POST',
        body: orderItemsPayload
      }).catch(e => console.warn('[Supabase] order_items insert warning:', e.message));
    }

    return newOrder || { ...orderPayload, id: Date.now() };
  },

  async getOrders() {
    try {
      const [orders, items] = await Promise.all([
        sbFetch('/orders?select=*&order=id.desc&limit=100'),
        sbFetch('/order_items?select=*&order=id.asc')
      ]);
      return (orders || []).map(o => {
        const orderItems = (items || []).filter(i => String(i.order_id) === String(o.id));
        const itemsStr = orderItems.map(i => `${i.name} x${i.qty}`).join(', ');
        return {
          ...o,
          order_status: o.order_status || o.status || 'Placed',
          payment_status: o.payment_status || 'Pending',
          payment_method: o.payment_method || 'COD',
          items: itemsStr || 'Items ordered',
          itemsList: orderItems
        };
      });
    } catch (e) {
      console.error('[Supabase] getOrders error:', e.message);
      return [];
    }
  },

  async findOrdersByQuery(query, phoneFilter = '') {
    try {
      const cleanId = cleanFilterToken(query);
      const cleanPhone = String(phoneFilter || '').replace(/\D/g, '').slice(-10);
      let filter = '';
      if (/^\d+$/.test(cleanId) && cleanPhone.length === 10) {
        filter = `id=eq.${cleanId}&phone=eq.${encodeURIComponent(cleanPhone)}`;
      } else if (cleanPhone.length === 10) {
        filter = `phone=eq.${encodeURIComponent(cleanPhone)}`;
      } else if (/^\d{10}$/.test(cleanId)) {
        filter = `phone=eq.${encodeURIComponent(cleanId)}`;
      } else {
        return [];
      }
      const [orders, items] = await Promise.all([
        sbFetch(`/orders?select=*&${filter}&order=id.desc&limit=20`),
        sbFetch('/order_items?select=*')
      ]);
      return (orders || []).map(o => {
        const orderItems = (items || []).filter(i => String(i.order_id) === String(o.id));
        return {
          ...o,
          order_status: o.order_status || o.status || 'Placed',
          payment_status: o.payment_status || 'Pending',
          payment_method: o.payment_method || 'COD',
          itemsList: orderItems
        };
      });
    } catch (e) {
      console.error('[Supabase] findOrdersByQuery error:', e.message);
      return [];
    }
  },

  async verifyDeliveryPin(id, pin) {
    try {
      const rows = await sbFetch(`/orders?id=eq.${encodeURIComponent(id)}&select=*&limit=1`);
      if (!rows || !rows[0]) return { success: false, error: 'Order not found' };
      const order = rows[0];
      const entered = String(pin || '').trim();
      if (!entered || String(order.delivery_pin).trim() !== entered) {
        return { success: false, error: 'Incorrect 4-digit Delivery PIN' };
      }
      const updated = await sbFetch(`/orders?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: {
          status: 'Delivered',
          order_status: 'Delivered',
          payment_status: 'Paid'
        }
      });
      return { success: true, order: Array.isArray(updated) ? updated[0] : order };
    } catch (e) {
      return { success: false, error: e.message };
    }
  },

  async updateOrderStatus(id, status, paymentStatus) {
    try {
      const body = { status, order_status: status };
      if (paymentStatus) body.payment_status = paymentStatus;
      await sbFetch(`/orders?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body
      });
      return true;
    } catch (e) {
      console.error('[Supabase] updateOrderStatus error:', e.message);
      return false;
    }
  },

  // ---------- Offers Management ----------
  async getOffers() {
    try {
      const rows = await sbFetch('/offers?select=*&order=id.desc');
      return rows || [];
    } catch (e) {
      return [];
    }
  },

  async createOffer(offer) {
    return sbFetch('/offers', {
      method: 'POST',
      body: {
        code: String(offer.code || '').toUpperCase().trim(),
        description: String(offer.description || '').trim(),
        discount_percent: Number(offer.discount_percent || 0),
        min_order: Number(offer.min_order || 0),
        active: offer.active !== undefined ? Boolean(offer.active) : true
      }
    });
  },

  async deleteOffer(id) {
    return sbFetch(`/offers?id=eq.${encodeURIComponent(id)}`, {
      method: 'DELETE'
    });
  },

  // ---------- Themes Management ----------
  async getThemes() {
    try {
      const rows = await sbFetch('/themes?select=*&order=id.asc');
      return rows || [];
    } catch (e) {
      return [];
    }
  },

  async setTheme(themeKey) {
    return this.setSetting('theme_mode', themeKey);
  },

  // ---------- Persistent Customer Users ----------
  async findUserByPhoneOrEmail(identifier) {
    const clean = cleanFilterToken(identifier);
    if (!clean) return null;
    const rows = await sbFetch(`/users?or=(phone.eq.${encodeURIComponent(clean)},email.eq.${encodeURIComponent(clean.toLowerCase())})&select=*&limit=1`);
    return rows && rows[0] ? rows[0] : null;
  },

  async findUserById(id) {
    if (!id) return null;
    const rows = await sbFetch(`/users?id=eq.${encodeURIComponent(id)}&select=*&limit=1`);
    return rows && rows[0] ? rows[0] : null;
  },

  async createUser({ name, phone, email, password_hash, is_email_verified = false, is_phone_verified = false, password_version = 0 }) {
    const safeHash = ensureBcryptHash(password_hash);
    const inserted = await sbFetch('/users', {
      method: 'POST',
      body: {
        name: String(name || 'Customer').trim(),
        phone: String(phone || '').trim(),
        email: String(email || '').trim().toLowerCase(),
        password_hash: safeHash,
        is_email_verified: !!is_email_verified,
        is_phone_verified: !!is_phone_verified,
        password_version: Number(password_version || 0)
      }
    });
    return Array.isArray(inserted) ? inserted[0] : inserted;
  },

  async updateUserPassword({ id, phone, password_hash }) {
    const safeHash = ensureBcryptHash(password_hash);
    const filter = id ? `id=eq.${encodeURIComponent(id)}` : `phone=eq.${encodeURIComponent(String(phone||'').trim())}`;
    return sbFetch(`/users?${filter}`, { method: 'PATCH', body: { password_hash: safeHash } });
  },

  async setUserPasswordVersion(id, pv) {
    if (!id) return null;
    return sbFetch(`/users?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: { password_version: Number(pv || 0) } });
  },

  // ---------- OTP Records (user_otps) ----------
  async createOtpRecord(record) {
    const payload = {
      purpose: String(record.purpose || ''),
      channel: String(record.channel || ''),
      target: String(record.target || '').toLowerCase(),
      code_hash: String(record.code_hash || ''),
      expires_at: record.expires_at,
      attempts: Number(record.attempts || 0),
      max_attempts: Number(record.max_attempts || 5),
      consumed: !!record.consumed,
      meta: record.meta || {}
    };
    const rows = await sbFetch('/user_otps', { method: 'POST', body: payload });
    return Array.isArray(rows) ? rows[0] : rows;
  },

  async getLatestOtpRecord({ purpose, channel, target }) {
    const rows = await sbFetch(`/user_otps?purpose=eq.${encodeURIComponent(purpose)}&channel=eq.${encodeURIComponent(channel)}&target=eq.${encodeURIComponent(String(target||'').toLowerCase())}&select=*&order=id.desc&limit=1`);
    return rows && rows[0] ? rows[0] : null;
  },

  async incrementOtpAttempts(id, attempts) {
    if (!id) return null;
    return sbFetch(`/user_otps?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: { attempts: Number(attempts) } });
  },

  async consumeOtpRecord(id) {
    if (!id) return null;
    return sbFetch(`/user_otps?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: { consumed: true, consumed_at: new Date().toISOString() } });
  },

  // ---------- Consultants Management ----------
  async getConsultants() {
    const rows = await sbFetch('/consultants?select=*&order=id.asc');
    return rows || [];
  },

  async getConsultantByUsername(username) {
    const clean = encodeURIComponent(cleanFilterToken(username).toLowerCase());
    if (!clean) return null;
    const rows = await sbFetch(`/consultants?username=ilike.${clean}&select=*&limit=1`);
    return rows && rows[0] ? rows[0] : null;
  },

  async getConsultantById(id) {
    const rows = await sbFetch(`/consultants?id=eq.${encodeURIComponent(id)}&select=*&limit=1`);
    return rows && rows[0] ? rows[0] : null;
  },

  async createConsultant({ name, username, password_hash, specialty }) {
    const safeHash = ensureBcryptHash(password_hash);
    const inserted = await sbFetch('/consultants', {
      method: 'POST',
      body: {
        name: String(name).trim(),
        username: String(username).trim().toLowerCase(),
        password_hash: safeHash,
        specialty: String(specialty || 'Study Abroad & Visa Consultant').trim(),
        is_active: true
      }
    });
    return Array.isArray(inserted) ? inserted[0] : inserted;
  },

  async deleteConsultant(id) {
    return sbFetch(`/consultants?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  // ---------- Consultations & Bookings ----------
  async getConsultations() {
    const rows = await sbFetch('/consultations?select=*&order=id.desc&limit=200');
    return rows || [];
  },

  async getConsultationsByConsultant(consultantId) {
    const rows = await sbFetch(`/consultations?assigned_consultant_id=eq.${encodeURIComponent(consultantId)}&select=*&order=id.desc`);
    return rows || [];
  },

  async getConsultationsByPhoneOrUser({ phone, user_id, email } = {}) {
    const filters = [];
    if (user_id && /^\d+$/.test(String(user_id))) filters.push(`user_id.eq.${user_id}`);
    const cleanPhone = cleanFilterToken(phone);
    if (cleanPhone) filters.push(`phone.eq.${encodeURIComponent(cleanPhone)}`);
    const cleanEmail = cleanFilterToken(email).toLowerCase();
    if (cleanEmail) filters.push(`email.eq.${encodeURIComponent(cleanEmail)}`);
    if (!filters.length) return [];
    const rows = await sbFetch(`/consultations?or=(${filters.join(',')})&select=*&order=id.desc`);
    return rows || [];
  },

  async getConsultationByCode(bookingCode) {
    const clean = encodeURIComponent(String(bookingCode || '').trim().toUpperCase());
    const rows = await sbFetch(`/consultations?booking_code=eq.${clean}&select=*&limit=1`);
    return rows && rows[0] ? rows[0] : null;
  },

  async getConsultationById(id) {
    const rows = await sbFetch(`/consultations?id=eq.${encodeURIComponent(id)}&select=*&limit=1`);
    return rows && rows[0] ? rows[0] : null;
  },

  async createConsultation(data) {
    // Generate sequential ASH-CONS-101+ code if not supplied
    let bookingCode = data.booking_code;
    if (!bookingCode) {
      const existing = await sbFetch('/consultations?select=id&order=id.desc&limit=1').catch(() => []);
      const nextNum = 101 + ((existing && existing[0] && Number(existing[0].id)) || 0);
      bookingCode = `ASH-CONS-${nextNum}`;
    }
    const payload = {
      booking_code: bookingCode,
      user_id: data.user_id || null,
      full_name: String(data.full_name).trim(),
      age: data.age ? Number(data.age) : null,
      phone: String(data.phone).trim(),
      email: String(data.email || '').trim().toLowerCase(),
      city_state: String(data.city_state || '').trim(),
      highest_qualification: String(data.highest_qualification || '').trim(),
      score_cgpa: String(data.score_cgpa || '').trim(),
      passing_year: String(data.passing_year || '').trim(),
      preferred_country: String(data.preferred_country || '').trim(),
      service_type: String(data.service_type).trim(),
      fee_paid: Number(data.fee_paid || 0),
      payment_status: data.payment_status || 'Paid',
      payment_ref: String(data.payment_ref || '').trim(),
      status: data.status || 'Pending Approval',
      progress_stage: data.progress_stage || 'Application Received',
      assigned_consultant_id: null,
      assigned_consultant_name: '',
      assigned_consultant_username: ''
    };
    const inserted = await sbFetch('/consultations', { method: 'POST', body: payload });
    return Array.isArray(inserted) ? inserted[0] : inserted;
  },

  async updateConsultation(id, patch) {
    const body = { ...patch, updated_at: new Date().toISOString() };
    const updated = await sbFetch(`/consultations?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body
    });
    return Array.isArray(updated) ? updated[0] : updated;
  },

  // ---------- Consultation Messages ----------
  async getConsultationMessages(bookingCode) {
    const clean = encodeURIComponent(String(bookingCode || '').trim().toUpperCase());
    const rows = await sbFetch(`/consultation_messages?booking_code=eq.${clean}&select=*&order=id.asc`);
    return rows || [];
  },

  async addConsultationMessage({ consultation_id, booking_code, sender_role, sender_name, message }) {
    const inserted = await sbFetch('/consultation_messages', {
      method: 'POST',
      body: {
        consultation_id: Number(consultation_id),
        booking_code: String(booking_code).trim().toUpperCase(),
        sender_role: String(sender_role).trim(),
        sender_name: String(sender_name).trim(),
        message: String(message).trim()
      }
    });
    return Array.isArray(inserted) ? inserted[0] : inserted;
  }
};

module.exports = supabaseDb;
