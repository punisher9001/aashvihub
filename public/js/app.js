
// User selected active color per product (productId -> colorName)
const selectedColors = {};

window.selectProductColor = function(productId, colorName, event) {
  if (event) event.stopPropagation();
  selectedColors[productId] = colorName;
  renderProducts();
};

function getColorHexCode(name) {
  const map = {
    red: '#ef4444', blue: '#3b82f6', black: '#0f172a', white: '#f8fafc',
    green: '#10b981', yellow: '#eab308', pink: '#ec4899', navy: '#1e3a8a',
    maroon: '#881337', grey: '#64748b', gray: '#64748b', orange: '#f97316',
    purple: '#a855f7', brown: '#78350f', beige: '#f5f5dc', olive: '#808000'
  };
  return map[String(name).toLowerCase()] || '#94a3b8';
}


function scrollToTopInstant() {
  try {
    window.scrollTo({ top: 0, behavior: 'instant' });
  } catch (e) {
    window.scrollTo(0, 0);
  }
}

// User selected active variant per product (productId -> variantObj)
const selectedVariants = {};

// Open Product Modal alias (Requirement #4)
window.openProductModal = function(id) {
  openDetail(id);
};

window.selectProductVariant = function(productId, varName, event) {
  if (event) event.stopPropagation();
  const p = st.products.find(x => x.id === productId) || 
            st.categoryProducts.find(x => x.id === productId) || 
            st.searchResults.find(x => x.id === productId) ||
            (cart[productId] && cart[productId].p);
  if (!p || !Array.isArray(p.variants)) return;

  const vObj = p.variants.find(v => v.name === varName);
  if (!vObj || vObj.stock <= 0) return;

  selectedVariants[productId] = vObj;
  renderProducts();
};


// Variant selection helper
window.onVariantSelected = function(productId, variantName) {
  const sel = document.querySelector(`#variantSelect_${productId}`);
  const opt = sel ? sel.options[sel.selectedIndex] : null;
  const stock = opt ? parseInt(opt.dataset.stock, 10) : 0;
  const addBtn = document.querySelector(`#addBtn_${productId}`);
  const oosBadge = document.querySelector(`#oosBadge_${productId}`);

  if (stock <= 0) {
    if (addBtn) {
      addBtn.disabled = true;
      addBtn.style.opacity = '0.5';
      addBtn.textContent = 'Out of Stock';
    }
    if (oosBadge) oosBadge.style.display = 'inline-block';
  } else {
    if (addBtn) {
      addBtn.disabled = false;
      addBtn.style.opacity = '1';
      addBtn.textContent = '+ Add to Cart';
    }
    if (oosBadge) oosBadge.style.display = 'none';
  }
};

// ==========================================================================
// Aashvi Hub - Core Store Logic
// ==========================================================================

const $ = s => document.querySelector(s);
const $$ = s => document.querySelectorAll(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = n => '₹' + (Math.round(Number(n) * 100) / 100).toLocaleString('en-IN');

let lang = localStorage.lang && I18N[localStorage.lang] ? localStorage.lang : 'en';
const T = k => (I18N[lang] && I18N[lang][k]) || (I18N.en && I18N.en[k]) || k;

let cart = {};
try { cart = JSON.parse(localStorage.cart || '{}'); } catch { cart = {}; }

let wishlist = [];
try { wishlist = JSON.parse(localStorage.getItem('aashvi_wishlist') || '[]'); } catch { wishlist = []; }

let customerUser = null;
try { customerUser = JSON.parse(localStorage.getItem('customerUser') || 'null'); } catch { customerUser = null; }
let customerToken = localStorage.getItem('customerToken') || '';

// State
const st = {
  catalog: [],
  cat: null,
  sub: null,
  view: 'home',
  prevView: 'home',
  products: [],
  categoryProducts: [],
  searchResults: [],
  cfg: {
    shop: 'Aashvi Hub',
    free_delivery_above: 499,
    delivery_fee: 40
  },
  eta: null,
  pct: 0,
  minOrder: 0,
  code: '',
  timer: null,
  searchTimer: null,
  // Filters
  sort: 'featured',
  priceRange: 'all',
  stockOnly: false
};

const FX = {
  diwali: ['🎆', '🪔', '✨', '🎇'],
  eid: ['🌙', '⭐', '✨'],
  holi: ['🎨', '💦', '🌸'],
  navratri: ['🪔', '🌸', '✨'],
  christmas: ['❄️', '🎄', '⭐'],
  independence: ['🇮🇳', '✨'],
  newyear: ['🎉', '✨', '🎊']
};

// Toast Notifications
function showToast(message, type = 'success') {
  const container = $('#toastContainer');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.innerHTML = `<span>${message}</span>`;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(-10px)';
    toast.style.transition = 'all 0.25s ease';
    setTimeout(() => toast.remove(), 250);
  }, 2800);
}

// API Helper (auto-attaches customerToken when signed in)
async function api(url, opt = {}) {
  try {
    const headers = { ...(opt.headers || {}) };
    if (customerToken && !headers.Authorization) {
      headers.Authorization = `Bearer ${customerToken}`;
    }
    const r = await fetch(url, { ...opt, headers });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Server request error');
    return j;
  } catch (err) {
    throw err;
  }
}

// Internationalization Handler
function applyLang() {
  const L = I18N[lang] || I18N.en;
  document.documentElement.lang = lang;
  document.body.dir = L.rtl ? 'rtl' : 'ltr';

  // Translate all marked elements
  $$('[data-t]').forEach(e => {
    const k = e.dataset.t;
    if (k && T(k)) e.textContent = T(k);
  });
  $$('[data-ph]').forEach(e => {
    const k = e.dataset.ph;
    if (k && T(k)) e.placeholder = T(k);
  });

  // Update Sort dropdown options
  const sortSelect = $('#sortSelect');
  if (sortSelect) {
    sortSelect.querySelectorAll('option').forEach(opt => {
      const k = opt.dataset.t;
      if (k && T(k)) opt.textContent = T(k);
    });
  }

  // Update Price Filter Chips
  const priceChips = $('#priceChips');
  if (priceChips) {
    priceChips.querySelectorAll('button').forEach(btn => {
      const k = btn.dataset.t;
      if (k && T(k)) btn.textContent = T(k);
    });
  }

  renderEta();
  renderCats();
  renderSubs();
  renderProducts();
  renderCart();
}

// Dynamic Festival Themes
async function loadTheme() {
  try {
    const t = await api('/api/theme');
    document.body.dataset.theme = t.key;
    const b = $('#banner');
    if (t.key !== 'default') {
      b.textContent = t.name;
      b.hidden = false;
    } else {
      b.hidden = true;
    }
    const fx = $('#fx');
    fx.innerHTML = '';
    clearInterval(st.timer);
    const list = FX[t.key];
    if (list) {
      st.timer = setInterval(() => {
        if (fx.children.length > 30) return;
        const e = document.createElement('span');
        e.className = 'fall';
        e.textContent = list[Math.floor(Math.random() * list.length)];
        e.style.left = Math.random() * 100 + 'vw';
        e.style.fontSize = 18 + Math.random() * 22 + 'px';
        e.style.animationDuration = 5 + Math.random() * 6 + 's';
        fx.appendChild(e);
        setTimeout(() => e.remove(), 11000);
      }, 500);
    }
  } catch (e) {
    console.warn('Theme load notice:', e.message);
  }
}

// ==========================================================================
// Blinkit-Style Navigation & Category Controller
// ==========================================================================

// Render Main Category Cards on Home Page
function renderCats() {
  const container = $('#cats');
  if (!container) return;

  container.innerHTML = st.catalog.map(c => {
    const translatedName = T('cat_' + c.id) || c.name;
    const subCount = c.subs ? c.subs.length : 0;
    return `
      <div class="cat ${st.cat === c.id ? 'on' : ''}" data-id="${c.id}" title="Click to view all ${esc(translatedName)}">
        <span class="ic">${esc(c.icon || '🛍️')}</span>
        <span class="cat-name">${esc(translatedName)}</span>
        <small style="color:var(--text-muted); font-size:11.5px; margin-top:3px; display:block;">${subCount} Subcategories</small>
        <span style="display:inline-block; margin-top:6px; font-size:12px; font-weight:700; color:var(--primary);">Explore →</span>
      </div>
    `;
  }).join('');

  container.querySelectorAll('.cat').forEach(e => {
    e.onclick = () => {
      openCategory(+e.dataset.id);
    };
  });
}

// Open Dedicated Category Page View (Blinkit Style)
async function openCategory(catId, subId = null) {
  st.prevView = st.view;
  st.view = 'category';
  st.cat = catId;
  st.sub = subId;
  scrollToTopInstant();

  // View Visibility Switching
  setPortalMode('category');

  // Clear search input if switching to category view
  const searchInput = $('#search');
  if (searchInput) searchInput.value = '';
  const clearBtn = $('#clearSearch');
  if (clearBtn) clearBtn.hidden = true;

  // Update Category Sticky Header
  const currentCat = st.catalog.find(c => c.id === catId);
  if (currentCat) {
    const catName = T('cat_' + currentCat.id) || currentCat.name;
    const iconEl = $('#catViewIcon');
    if (iconEl) iconEl.textContent = currentCat.icon || '🍲';
    const titleEl = $('#catViewTitle');
    if (titleEl) titleEl.textContent = catName;
    const countEl = $('#catViewCountBadge');
    if (countEl) countEl.textContent = 'Loading products...';

    // Quick Category Switcher Pills
    const switcherEl = $('#catQuickSwitcher');
    if (switcherEl) {
      switcherEl.innerHTML = st.catalog.map(c => {
        const isActive = c.id === catId;
        const name = T('cat_' + c.id) || c.name;
        return `
          <button class="cat-quick-pill ${isActive ? 'active' : ''}" data-cat="${c.id}">
            <span>${c.icon || '🛍️'}</span>
            <span>${esc(name)}</span>
          </button>
        `;
      }).join('');

      switcherEl.querySelectorAll('.cat-quick-pill').forEach(b => {
        b.onclick = () => openCategory(+b.dataset.cat);
      });
    }
  }

  // Render Subcategories Sidebar / Tabs
  renderSubs();

  // Load Products for this Category
  await loadCategoryProducts();

  // Smooth scroll to top of category view
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// Render Subcategories Sidebar / Visual Pills
function renderSubs() {
  const container = $('#subs');
  if (!container) return;

  const currentCat = st.catalog.find(x => String(x.id) === String(st.cat));
  if (!currentCat) {
    container.innerHTML = '';
    return;
  }

  const catName = T('cat_' + currentCat.id) || currentCat.name;
  const isAllActive = !st.sub;

  const allItem = `
    <button class="subnav-tab-item ${isAllActive ? 'active' : ''}" data-id="">
      <span>All ${esc(catName)}</span>
      <span class="tab-check">✓</span>
    </button>
  `;

  const subItems = (currentCat.subs || []).map(s => {
    const isSubActive = String(st.sub) === String(s.id);
    const subName = T('sub_' + s.id) || s.name;
    return `
      <button class="subnav-tab-item ${isSubActive ? 'active' : ''}" data-id="${s.id}">
        <span>${esc(subName)}</span>
        <span class="tab-check">✓</span>
      </button>
    `;
  }).join('');

  container.innerHTML = allItem + subItems;

  container.querySelectorAll('.subnav-tab-item').forEach(btn => {
    btn.onclick = () => {
      st.sub = btn.dataset.id ? +btn.dataset.id : null;
      renderSubs();
      loadCategoryProducts();
      scrollToTopInstant();
    };
  });
}

// Fetch and Render Products for Active Category & Subcategory
async function loadCategoryProducts() {
  const currentCat = st.catalog.find(x => String(x.id) === String(st.cat)) || null;
  const catName = currentCat ? (T('cat_' + currentCat.id) || currentCat.name) : 'Category';
  const subObj = currentCat && currentCat.subs && currentCat.subs.find(x => String(x.id) === String(st.sub));
  const subName = subObj ? (T('sub_' + subObj.id) || subObj.name) : `All ${catName}`;

  const headerEl = $('#catSectionHeader');
  if (headerEl) headerEl.textContent = subName;

  try {
    // Fetch all products with cache-busting timestamp to avoid stale caches
    const allProds = await api('/api/products?_t=' + Date.now());

    // Comprehensive client-side multi-field matching:
    // Matches by category_id, subcategory_id, name strings, and parent category association
    st.categoryProducts = (allProds || []).filter(p => {
      // 1. Subcategory filter active
      if (st.sub) {
        const subIdStr = String(st.sub).trim().toLowerCase();
        const subNameStr = subObj ? String(subObj.name || '').trim().toLowerCase() : '';

        // Match by subcategory_id (number or string)
        if (p.subcategory_id !== undefined && String(p.subcategory_id).trim() === subIdStr) return true;
        if (p.sub_category_id !== undefined && String(p.sub_category_id).trim() === subIdStr) return true;

        // Match by subcategory name case-insensitively
        if (p.subcategory && String(p.subcategory).trim().toLowerCase() === subNameStr) return true;
        if (p.sub_category && String(p.sub_category).trim().toLowerCase() === subNameStr) return true;
        if (p.sub && String(p.sub).trim().toLowerCase() === subNameStr) return true;

        return false;
      }

      // 2. Main Category filter active (All Subcategories in this category)
      if (st.cat) {
        const catIdStr = String(st.cat).trim().toLowerCase();
        const catNameStr = currentCat ? String(currentCat.name || '').trim().toLowerCase() : '';

        // Direct category_id match
        if (p.category_id !== undefined && String(p.category_id).trim() === catIdStr) return true;

        // Direct category name match
        if (p.category && String(p.category).trim().toLowerCase() === catNameStr) return true;

        // Match if product's subcategory belongs to this category
        if (currentCat && Array.isArray(currentCat.subs)) {
          const catSubIds = currentCat.subs.map(s => String(s.id).trim());
          const catSubNames = currentCat.subs.map(s => String(s.name || '').trim().toLowerCase());

          if (p.subcategory_id !== undefined && catSubIds.includes(String(p.subcategory_id).trim())) return true;
          if (p.sub_category_id !== undefined && catSubIds.includes(String(p.sub_category_id).trim())) return true;
          if (p.subcategory && catSubNames.includes(String(p.subcategory).trim().toLowerCase())) return true;
          if (p.sub_category && catSubNames.includes(String(p.sub_category).trim().toLowerCase())) return true;
        }

        return false;
      }

      return true;
    });
  } catch (err) {
    console.error('Error fetching category products:', err);
    st.categoryProducts = [];
  }

  const badgeTop = $('#catViewCountBadge');
  if (badgeTop) {
    badgeTop.textContent = `${st.categoryProducts.length} product${st.categoryProducts.length === 1 ? '' : 's'} available`;
  }

  renderCategoryProducts();
}

function renderCategoryProducts() {
  const grid = $('#catGrid');
  const empty = $('#catEmptyGrid');
  const countBadge = $('#catProductsBadge');
  const filtered = getFilteredList(st.categoryProducts);
  renderProductGrid(filtered, grid, empty, countBadge);
}

// Central Portal Mode Switcher: 'gateway' | 'consultancy' | 'home' | 'category' | 'search'
function setPortalMode(mode) {
  const gwView = $('#gatewayView');
  const consView = $('#consultancyView');
  const homeView = $('#homeView');
  const catView = $('#categoryView');
  const searchView = $('#searchView');

  if (gwView) gwView.hidden = mode !== 'gateway';
  if (consView) consView.hidden = mode !== 'consultancy';
  if (homeView) homeView.hidden = mode !== 'home';
  if (catView) catView.hidden = mode !== 'category';
  if (searchView) searchView.hidden = mode !== 'search';

  const activePill = (mode === 'category' || mode === 'search') ? 'home' : mode;
  $$('.mode-pill-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.mode === activePill);
  });

  if (mode === 'consultancy') {
    loadConsultancyFees().catch(() => {});
  }
}

// Return Cleanly to Main Store View
function goToHome() {
  st.view = 'home';
  st.cat = null;
  st.sub = null;

  const searchInput = $('#search');
  if (searchInput) searchInput.value = '';
  const clearBtn = $('#clearSearch');
  if (clearBtn) clearBtn.hidden = true;

  setPortalMode('home');

  loadHomeProducts();
  scrollToTopInstant();
}

// Fetch and Render Home Featured Products
async function loadHomeProducts() {
  try {
    st.products = await api('/api/products');
  } catch (err) {
    console.error('Error fetching home products:', err);
    st.products = [];
  }
  renderHomeProducts();
}

function renderHomeProducts() {
  const grid = $('#grid');
  const empty = $('#emptyGrid');
  const countBadge = $('#productCountBadge');
  const filtered = getFilteredList(st.products);
  renderProductGrid(filtered, grid, empty, countBadge);
}

// Blinkit-Style Live Search Handler
function handleSearchInput() {
  const qv = ($('#search').value || '').trim();

  if (!qv) {
    if (st.view === 'search') {
      if (st.prevView === 'category' && st.cat) {
        openCategory(st.cat, st.sub);
      } else {
        goToHome();
      }
    }
    return;
  }

  if (st.view !== 'search') {
    st.prevView = st.view;
    scrollToTopInstant();
  }
  st.view = 'search';
  setPortalMode('search');

  const clearBtn = $('#clearSearch');
  if (clearBtn) clearBtn.hidden = false;

  const queryText = $('#searchQueryText');
  if (queryText) queryText.textContent = qv;

  const backBtnText = $('#searchBackBtnText');
  if (backBtnText) {
    backBtnText.textContent = st.prevView === 'category' ? '← Back to Category' : '← Back to Home';
  }

  clearTimeout(st.searchTimer);
  st.searchTimer = setTimeout(loadSearchResults, 200);
}

async function loadSearchResults() {
  const qv = ($('#search').value || '').trim();
  if (!qv) return;

  try {
    st.searchResults = await api('/api/products?q=' + encodeURIComponent(qv));
  } catch (err) {
    console.error('Error fetching search results:', err);
    st.searchResults = [];
  }
  renderSearchResults();
}

function renderSearchResults() {
  const grid = $('#searchGrid');
  const empty = $('#searchEmptyGrid');
  const countBadge = $('#searchCountBadge');
  const filtered = getFilteredList(st.searchResults);
  renderProductGrid(filtered, grid, empty, countBadge);
}

// Master Router for Rendering
function loadProducts() {
  if (st.view === 'category') {
    loadCategoryProducts();
  } else if (st.view === 'search') {
    loadSearchResults();
  } else {
    loadHomeProducts();
  }
}

function renderProducts() {
  if (st.view === 'category') {
    renderCategoryProducts();
  } else if (st.view === 'search') {
    renderSearchResults();
  } else {
    renderHomeProducts();
  }
}

// Filter and Sort Engine (Applies to whichever list is passed)
function getFilteredList(sourceList) {
  let list = [...(sourceList || [])];

  // In Stock Filter
  if (st.stockOnly) {
    list = list.filter(p => p.available && Number(p.stock) > 0);
  }

  // Price Range Filter
  if (st.priceRange === 'under_100') {
    list = list.filter(p => Number(p.price) < 100);
  } else if (st.priceRange === '100_300') {
    list = list.filter(p => Number(p.price) >= 100 && Number(p.price) <= 300);
  } else if (st.priceRange === '300_500') {
    list = list.filter(p => Number(p.price) >= 300 && Number(p.price) <= 500);
  } else if (st.priceRange === 'above_500') {
    list = list.filter(p => Number(p.price) > 500);
  }

  // Sorting
  if (st.sort === 'low_high') {
    list.sort((a, b) => Number(a.price) - Number(b.price));
  } else if (st.sort === 'high_low') {
    list.sort((a, b) => Number(b.price) - Number(a.price));
  } else if (st.sort === 'discount') {
    const disc = p => p.mrp > p.price ? ((p.mrp - p.price) / p.mrp) : 0;
    list.sort((a, b) => disc(b) - disc(a));
  }

  return list;
}

// Reusable Product Cards Grid Renderer
function renderProductGrid(visibleList, grid, empty, countBadge) {
  if (!grid) return;

  if (countBadge) {
    countBadge.textContent = `${visibleList.length} item${visibleList.length === 1 ? '' : 's'}`;
  }

  if (!visibleList.length) {
    grid.innerHTML = '';
    if (empty) empty.hidden = false;
    return;
  }

  if (empty) empty.hidden = true;

  grid.innerHTML = visibleList.map(p => {
    // Current selected variant or default first available
    const variants = Array.isArray(p.variants) && p.variants.length > 0
    ? p.variants
    : [{ name: p.unit || 'Standard', size: p.unit || 'Standard', color: 'Default', stock: Number(p.stock || 0), price: Number(p.price || 0) }];

    const activeVar = selectedVariants[p.id] || variants.find(v => v.stock > 0) || variants[0];
    const currentPrice = (activeVar && activeVar.price) ? activeVar.price : p.price;
    const isProductOOS = Number(p.stock || 0) <= 0 || !p.available;
    const off = p.mrp > currentPrice ? Math.round((1 - currentPrice / p.mrp) * 100) : 0;
    const cartItem = cart[p.id];
    const n = cartItem ? cartItem.qty : 0;
    const isWished = wishlist.some(w => w.id === p.id);

    const ctl = isProductOOS
       `<button class="btn-unavailable" disabled style="width:100%; padding:8px 12px; border-radius:8px; font-weight:700;">Out of Stock</button>`
      ? n
         `<div class="qty-control" onclick="event.stopPropagation()">
             <button data-m="${p.id}" aria-label="Decrease quantity">−</button>
             <b>${n}</b>
             <button data-a="${p.id}" aria-label="Increase quantity">+</button>
           </div>`
        : `<button class="btn-add" data-a="${p.id}" style="width:100%; font-weight:700;">+ ${esc(T('add'))}</button>`;

    return `
      <div class="card ${isProductOOS ? 'na' : ''}" 
           style="position:relative; cursor:pointer;" 
           onclick="openProductModal(${p.id})"
           title="Click to view ${esc(p.name)}">
        <button class="btn-wish-toggle" data-w="${p.id}" title="${isWished ? 'Remove from Wishlist' : 'Add to Wishlist'}" style="position:absolute; top:8px; right:8px; background:white; border:none; border-radius:50%; width:32px; height:32px; display:flex; align-items:center; justify-content:center; box-shadow:0 2px 8px rgba(0,0,0,0.12); cursor:pointer; font-size:16px; z-index:10; transition:transform 0.2s;" onclick="event.stopPropagation(); toggleWishlist(${p.id});">
          ${isWished ? '??' : '??'}
        </button>
        <div class="card-top">
          ${off ? `<div class="discount-badge">${off}% ${esc(T('off'))}</div>` : ''}
          <div class="doctor-verified-tag">✓ Verified</div>
          <div class="img-box">
            ${p.image ? `<img src="${esc(p.image)}" alt="${esc(p.name)}" loading="lazy">` : '<span style="font-size:42px">📦</span>'}
          </div>
        </div>

        <div class="card-meta">
          <div class="un">${esc(p.unit || (activeVar ? activeVar.name : 'Standard Unit'))}</div>
          <div class="nm">${esc(p.name)}</div>
          <div class="rating-line">
            <span>★★★★★</span>
            <span class="rating-count">(4.9)</span>
          </div>
        </div>

        <div class="card-bottom">
          <div class="price-box">
            <div class="price-main">${inr(currentPrice)}</div>
            ${p.mrp > currentPrice ? `
              <div class="price-mrp-row">
                <s>${inr(p.mrp)}</s>
                <span class="save-tag">Save ${inr(p.mrp - currentPrice)}</span>
              </div>
            ` : ''}
          </div>
          <div class="card-cta" onclick="event.stopPropagation()">${ctl}</div>
        </div>
      </div>
    `;
  }).join('');

  grid.querySelectorAll('[data-a]').forEach(e => e.onclick = (ev) => {
    ev.stopPropagation();
    changeQuantity(+e.dataset.a, 1);
  });
  grid.querySelectorAll('[data-m]').forEach(e => e.onclick = (ev) => {
    ev.stopPropagation();
    changeQuantity(+e.dataset.m, -1);
  });
}


function openDetail(id) {
  const p = st.products.find(x => x.id === id) || 
            st.categoryProducts.find(x => x.id === id) || 
            st.searchResults.find(x => x.id === id) || 
            (cart[id] && cart[id].p);
  if (!p) return;

  const variants = Array.isArray(p.variants) && p.variants.length > 0
    ? p.variants
    : [{ name: p.unit || 'Standard', stock: Number(p.stock || 0), price: Number(p.price || 0) }];

  const activeVar = selectedVariants[p.id] || variants.find(v => v.stock > 0) || variants[0];
  const currentPrice = (activeVar && activeVar.price) ? activeVar.price : p.price;
  const isVarOOS = !activeVar || activeVar.stock <= 0;
  const off = p.mrp > currentPrice ? Math.round((1 - currentPrice / p.mrp) * 100) : 0;
  const inCart = cart[p.id] ? cart[p.id].qty : 0;

  const colors = Array.isArray(p.colors) && p.colors.length > 0 ? p.colors : [];
  const activeColor = selectedColors[p.id] || colors[0] || '';

  const colorsHtml = colors.length > 0 ? `
    <div class="modal-color-box">
      <div class="modal-color-label">Select Color: <b>${esc(activeColor)}</b></div>
      <div class="modal-color-pills">
        ${colors.map(c => {
          const isSelected = activeColor === c;
          return `
            <button type="button" class="modal-color-pill ${isSelected ? 'selected' : ''}"
                    onclick="selectProductColor(${p.id}, '${esc(c)}'); openDetail(${p.id});">
              <span class="color-swatch-dot" style="background:${getColorHexCode(c)};"></span>
              ${esc(c)}
            </button>
          `;
        }).join('')}
      </div>
    </div>
  ` : '';

  const pillsHtml = variants.length > 1 ? `
    <div class="modal-variant-box">
      <div class="modal-variant-label">
        <span>Select Size / Pack Weight:</span>
        <span style="font-size:12px; color:${isVarOOS ? '#ef4444' : '#059669'}; font-weight:700;">
          ${isVarOOS ? 'Out of Stock' : `Available Stock: ${activeVar.stock}`}
        </span>
      </div>
      <div class="modal-variant-pills">
        ${variants.map(v => {
          const isSelected = activeVar && activeVar.name === v.name;
          const isOOS = v.stock <= 0;
          return `
            <button type="button" class="modal-variant-pill ${isSelected ? 'selected' : ''} ${isOOS ? 'out-of-stock' : ''}"
                    ${isOOS ? 'disabled' : ''}
                    onclick="selectProductVariant(${p.id}, '${esc(v.name)}'); openDetail(${p.id});">
              ${esc(v.name)}${v.price ? ` ? ${inr(v.price)}` : ''}${isOOS ? ' (Out of stock)' : ''}
            </button>
          `;
        }).join('')}
      </div>
    </div>
  ` : '';

  $('#modalBody').innerHTML = `
    <div class="modal-detail-wrap">
      ${p.image ? `<img src="${esc(p.image)}" class="modal-detail-img" alt="${esc(p.name)}">` : ''}
      <div class="un" style="color:var(--text-muted);font-weight:600;font-size:13px">${esc((activeVar ? activeVar.name : p.unit) || 'Standard')}</div>
      <h3 class="modal-detail-title">${esc(p.name)}</h3>

      <div class="price-box" style="margin: 8px 0 14px">
        <div style="font-size:24px;font-weight:800;color:var(--primary)">${inr(currentPrice)}</div>
        ${p.mrp > currentPrice ? `
          <div style="font-size:13.5px;color:var(--text-muted)">
            MRP: <s>${inr(p.mrp)}</s> • <strong style="color:var(--primary)">${off}% ${esc(T('off'))}</strong>
          </div>
        ` : ''}
      </div>

      ${colorsHtml}
      ${pillsHtml}

      <div class="modal-doctor-box">
        <strong>✓ 100% Quality Checked</strong>
        <p>${esc(p.description || 'Authentic quality assured with direct dispatch from central hub.')}</p>
      </div>

      ${p.details ? `
        <div style="margin: 14px 0">
          <h4 style="font-size:14.5px;font-weight:700;margin-bottom:6px">Product Details &amp; Specifications</h4>
          <p style="white-space:pre-wrap;font-size:13.5px;color:#334155;line-height:1.6">${esc(p.details)}</p>
        </div>
      ` : ''}

      <div style="display:flex;gap:10px;margin-top:20px;flex-wrap:wrap">
        <button id="modalAddBtn" class="primary-btn" style="flex:1" ${isVarOOS ? 'disabled style="flex:1; opacity:0.5;"' : ''}>
          ${isVarOOS ? 'Out of Stock' : (inCart ? `Add More (${inr(currentPrice)})` : `Add to Cart (${inr(currentPrice)})`)}
        </button>
      </div>
    </div>
  `;

  $('#modalAddBtn').onclick = () => {
    if (isVarOOS) return;
    changeQuantity(p.id, 1);
    showToast(`Added "${p.name}"`);
    $('#modal').hidden = true;
  };

  $('#modal').hidden = false;
}


function findMatchingVariant(p, size, color) {
  if (!p) return null;
  const variants = Array.isArray(p.variants) && p.variants.length > 0
    ? p.variants
    : [{ name: p.unit || 'Standard', size: p.unit || 'Standard', color: 'Default', stock: Number(p.stock || 0), price: Number(p.price || 0) }];

  const targetSize = String(size || '').trim().toLowerCase();
  const targetColor = String(color || 'Default').trim().toLowerCase();

  // 1. Exact match on size AND color
  let match = variants.find(v => {
    const vSize = String(v.size || (v.name && v.name.includes(' - ') ? v.name.split(' - ')[0] : v.name) || '').trim().toLowerCase();
    const vColor = String(v.color || (v.name && v.name.includes(' - ') ? v.name.split(' - ')[1] : 'Default')).trim().toLowerCase();
    const sizeMatches = vSize === targetSize || String(v.name || '').trim().toLowerCase() === targetSize;
    const colorMatches = vColor === targetColor || (targetColor === 'default' && (!v.color || v.color.toLowerCase() === 'default'));
    return sizeMatches && colorMatches;
  });

  if (match) return match;

  // 2. Composite name match
  const comp = `${targetSize} - ${targetColor}`.toLowerCase();
  match = variants.find(v => String(v.name || '').trim().toLowerCase() === comp);
  if (match) return match;

  // 3. Fallback: If targetColor is 'default' and no color variant specified, match by size alone
  if (!targetColor || targetColor === 'default') {
    match = variants.find(v => {
      const vSize = String(v.size || (v.name && v.name.includes(' - ') ? v.name.split(' - ')[0] : v.name) || '').trim().toLowerCase();
      return vSize === targetSize || String(v.name || '').trim().toLowerCase() === targetSize;
    });
    if (match) return match;
  }

  return null;
}

window.updateCartItemSize = function(id, newSize) {
  if (!cart[id]) return;
  cart[id].size = newSize;
  const p = cart[id].p;
  const v = findMatchingVariant(p, newSize, cart[id].color);
  if (v && v.price) cart[id].p.price = v.price;
  cart[id].variant = v ? v.name : (newSize + (cart[id].color && cart[id].color !== 'Default' ? ' - ' + cart[id].color : ''));
  localStorage.cart = JSON.stringify(cart);
  renderCart();
  renderProducts();
};

window.updateCartItemColor = function(id, newColor) {
  if (!cart[id]) return;
  cart[id].color = newColor;
  const p = cart[id].p;
  const v = findMatchingVariant(p, cart[id].size, newColor);
  if (v && v.price) cart[id].p.price = v.price;
  cart[id].variant = v ? v.name : (cart[id].size + (newColor && newColor !== 'Default' ? ' - ' + newColor : ''));
  localStorage.cart = JSON.stringify(cart);
  renderCart();
  renderProducts();
};

window.removeCartItem = function(id) {
  delete cart[id];
  localStorage.cart = JSON.stringify(cart);
  renderCart();
  renderProducts();
  showToast('Item removed from cart', 'info');
};

function changeQuantity(id, delta) {
  const p = st.products.find(x => x.id === id) || 
            st.categoryProducts.find(x => x.id === id) || 
            st.searchResults.find(x => x.id === id) || 
            (cart[id] && cart[id].p);
  if (!p) return;

  const current = cart[id] ? cart[id].qty : 0;
  const next = current + delta;

  if (next <= 0) {
    delete cart[id];
  } else {
    // Current item size and color
    const curSize = (cart[id] && cart[id].size) || (p.variants && p.variants[0] && p.variants[0].size) || p.unit || 'Standard';
    const curColor = (cart[id] && cart[id].color) || (p.variants && p.variants[0] && p.variants[0].color) || (p.colors && p.colors[0]) || 'Default';
    const matchedV = findMatchingVariant(p, curSize, curColor);
    const maxStock = matchedV ? matchedV.stock : Number(p.stock || 0);

    if (next > maxStock) {
      showToast(`Only ${maxStock} items available for ${curSize} (${curColor})`, 'error');
      return;
    }

    const itemPrice = (matchedV && matchedV.price) ? matchedV.price : p.price;
    cart[id] = { 
      p: { ...p, price: itemPrice }, 
      qty: next, 
      size: curSize,
      color: curColor,
      variant: matchedV ? matchedV.name : (curSize + (curColor && curColor !== 'Default' ? ' - ' + curColor : ''))
    };
  }

  localStorage.cart = JSON.stringify(cart);
  renderProducts();
  renderCart();
}

// Totals Calculation
function calculateTotals() {
  const sub = Object.values(cart).reduce((sum, item) => sum + (Number(item.p.price) || 0) * (Number(item.qty) || 0), 0);
  const minOrder = Number(st.minOrder || 0);
  const discountVal = Number(st.discountVal !== undefined ? st.discountVal : (st.pct || 0));
  let disc = 0;

  if (discountVal > 0 && sub >= minOrder) {
    if (st.discountType === 'flat') {
      disc = Math.min(sub, discountVal);
    } else {
      disc = Math.round((sub * discountVal) / 100);
    }
  }

  const freeAbove = Number(st.cfg && st.cfg.free_delivery_above !== undefined ? st.cfg.free_delivery_above : 499);
  const fee = (!sub || (freeAbove > 0 && (sub - disc) >= freeAbove)) ? 0 : Number(st.cfg && st.cfg.delivery_fee !== undefined ? st.cfg.delivery_fee : 40);
  const total = Math.max(0, sub - disc + fee);

  return { sub, disc, fee, total, freeAbove };
}

// Render Cart Drawer
function renderCart() {
  const items = Object.entries(cart);
  const totalCount = items.reduce((sum, [, c]) => sum + c.qty, 0);

  // Update header indicators
  $('#cartCount').textContent = totalCount;
  const t = calculateTotals();
  const headerTotalEl = $('#cartTotalHeader');
  if (headerTotalEl) headerTotalEl.textContent = inr(t.total);

  // Free delivery progress meter
  const trackerEl = $('#freeDeliveryTracker');
  const trackerText = $('#trackerText');
  const trackerBar = $('#trackerBar');

  if (trackerEl && trackerText && trackerBar) {
    if (t.sub === 0) {
      trackerText.innerHTML = `Add items to qualify for <strong>FREE Delivery</strong> (Above ${inr(t.freeAbove)})`;
      trackerBar.style.width = '0%';
    } else if (t.sub >= t.freeAbove) {
      trackerText.innerHTML = `🎉 Congratulations! You have unlocked <strong>FREE Delivery</strong>!`;
      trackerBar.style.width = '100%';
    } else {
      const remaining = t.freeAbove - t.sub;
      const pct = Math.min(100, Math.round((t.sub / t.freeAbove) * 100));
      trackerText.innerHTML = `Add <strong>${inr(remaining)}</strong> more to get <strong>FREE Delivery</strong>!`;
      trackerBar.style.width = `${pct}%`;
    }
  }

  let hasOutOfStockCombinations = false;

  // Items List
  const listEl = $('#cartItems');
  if (items.length) {
    listEl.innerHTML = items.map(([id, c]) => {
      const p = c.p;
      const variants = Array.isArray(p.variants) && p.variants.length > 0 ? p.variants : [];
      
      // Sizes list
      const sizesList = (p.sizes && p.sizes.length) ? p.sizes : (variants.length ? [...new Set(variants.map(v => v.size || (v.name && v.name.includes(' - ') ? v.name.split(' - ')[0] : v.name)).filter(Boolean))] : [p.unit || 'Standard']);
      const curSize = c.size || (variants[0] && (variants[0].size || variants[0].name)) || p.unit || 'Standard';
      c.size = curSize;

      // Colors list
      const colorsList = (p.colors && p.colors.length) ? p.colors : (variants.length ? [...new Set(variants.map(v => v.color).filter(co => co && co.toLowerCase() !== 'default'))] : []);
      const curColor = c.color || (variants[0] && variants[0].color) || (colorsList[0] || 'Default');
      c.color = curColor;

      // Combination match & stock verification
      const matchedVariant = findMatchingVariant(p, curSize, curColor);
      const isOOS = !matchedVariant || matchedVariant.stock <= 0 || c.qty > matchedVariant.stock;
      if (isOOS) hasOutOfStockCombinations = true;

      const itemPrice = (matchedVariant && matchedVariant.price) ? matchedVariant.price : p.price;

      const sizeOptionsHtml = sizesList.map(s => `
        <option value="${esc(s)}" ${${s === curSize ? 'selected' : ''}>${esc(s)}</option>
      `).join('');

      const colorOptionsHtml = colorsList.length > 0  colorsList.map(co => `
        <option value="${esc(co)}" ${${co === curColor ? 'selected' : ''}>${esc(co)}</option>
      `).join('') : `<option value="Default" selected>Default</option>`;

      const statusBadge = (!matchedVariant || matchedVariant.stock <= 0)
         `<span style="color:#dc2626; font-size:11.5px; font-weight:800;">✕ Out of Stock</span>`
        : (c.qty > matchedVariant.stock) ? `<span style="color:#b91c1c; font-size:11.5px; font-weight:700;">? Only ${matchedVariant.stock} left</span>` : `<span style="color:#15803d; font-size:11.5px; font-weight:700;">? In Stock (${matchedVariant.stock})</span>`
           `<span style="color:#b45309; font-size:11.5px; font-weight:700;">Only ${matchedVariant.stock} in Stock</span>`
          : `<span style="color:#15803d; font-size:11.5px; font-weight:700;">✓ In Stock (${matchedVariant.stock})</span>`;

      return `
        <div class="cart-line" data-id="${id}" style="display:flex; flex-direction:column; align-items:stretch; gap:8px; padding:12px; border-bottom:1px solid #e2e8f0;">
          <div style="display:flex; align-items:center; gap:12px;">
            ${p.image ? `<img src="${esc(p.image)}" class="cart-line-img" alt="" style="width:52px; height:52px; border-radius:8px; object-fit:cover;">` : ''}
            <div class="cart-line-info" style="flex:1;">
              <div class="cart-line-name" style="font-weight:700; font-size:14px; color:#0f172a;">${esc(p.name)}</div>
              <div class="cart-line-price" style="font-weight:800; color:var(--primary); font-size:14px; margin-top:2px;">
                ${inr(itemPrice)} <small style="color:var(--text-muted); font-size:12px; font-weight:normal;">(${esc(curSize)})</small>
              </div>
            </div>
            <!-- Quantity Control + Easy Remove (🗑️) Button -->
            <div style="display:flex; align-items:center; gap:6px;">
              <div class="qty-control">
                <button data-m="${id}" aria-label="Decrease quantity">−</button>
                <b>${c.qty}</b>
                <button data-a="${id}" aria-label="Increase quantity">+</button>
              </div>
              <button class="btn-cart-remove" data-r="${id}" title="Remove item" aria-label="Remove item" style="background:#fee2e2; border:none; color:#ef4444; border-radius:8px; padding:6px 10px; cursor:pointer; font-size:15px; display:inline-flex; align-items:center; justify-content:center; font-weight:700;">
                🗑️
              </button>
            </div>
          </div>

          <!-- Size/Pack & Color Combination Matrix Selectors -->
          <div style="display:flex; flex-wrap:wrap; gap:10px; background:#f8fafc; padding:8px 10px; border-radius:8px; border:1px solid #e2e8f0; align-items:center;">
            <div style="display:flex; align-items:center; gap:6px;">
              <label style="font-size:11.5px; font-weight:700; color:#475569;">Size/Pack:</label>
              <select class="cart-size-select" style="padding:4px 8px; border-radius:6px; border:1px solid #cbd5e1; font-size:12px; font-weight:600; background:white; color:#0f172a;" onchange="updateCartItemSize(${id}, this.value)">
                ${sizeOptionsHtml}
              </select>
            </div>

            ${colorsList.length > 0  `
              <div style="display:flex; align-items:center; gap:6px;">
                <label style="font-size:11.5px; font-weight:700; color:#475569;">Color:</label>
                <select class="cart-color-select" style="padding:4px 8px; border-radius:6px; border:1px solid #cbd5e1; font-size:12px; font-weight:600; background:white; color:#0f172a;" onchange="updateCartItemColor(${id}, this.value)">
                  ${colorOptionsHtml}
                </select>
              </div>
            ` : ''}

            <div style="margin-left:auto;">
              ${statusBadge}
            </div>
          </div>

          <!-- Bold Red Alert if chosen combination is not available in stock -->
          ${isOOS  `
            <div class="cart-oos-alert" style="color:#b91c1c; font-weight:800; font-size:12px; background:#fef2f2; border:1.5px solid #ef4444; padding:8px 12px; border-radius:8px; display:flex; align-items:center; gap:6px; line-height:1.4;">
              <span style="font-size:15px;">⚠️</span>
              <span>Not Available in Stock — please choose another size or color</span>
            </div>
          ` : ''}
        </div>
      `;
    }).join('');
  } else {
    listEl.innerHTML = `
      <div class="empty-state" style="padding: 30px 10px; margin: 10px 0;">
        <div style="font-size:36px;margin-bottom:8px">🛒</div>
        <p style="margin:0">${esc(T('empty'))}</p>
      </div>
    `;
  }

  listEl.querySelectorAll('[data-a]').forEach(e => e.onclick = () => changeQuantity(+e.dataset.a, 1));
  listEl.querySelectorAll('[data-m]').forEach(e => e.onclick = () => changeQuantity(+e.dataset.m, -1));
  listEl.querySelectorAll('[data-r]').forEach(e => e.onclick = () => removeCartItem(+e.dataset.r));

  // Enable/Disable Place Order based on Stock Availability
  const placeBtn = $('#placeOrderBtn');
  const orderMsg = $('#orderMsg');
  if (placeBtn) {
    if (hasOutOfStockCombinations || !items.length) {
      placeBtn.disabled = true;
      placeBtn.style.opacity = '0.5';
      placeBtn.style.cursor = 'not-allowed';
      if (hasOutOfStockCombinations && orderMsg) {
        orderMsg.innerHTML = '<div style="color:#b91c1c; font-weight:800; font-size:12.5px; padding:8px 12px; background:#fef2f2; border:1.5px solid #fecaca; border-radius:8px; margin-top:8px; text-align:center;">⚠️ Not Available in Stock — please choose another size or color for marked items before placing order.</div>';
      } else if (orderMsg) {
        orderMsg.innerHTML = '';
      }
    } else {
      placeBtn.disabled = false;
      placeBtn.style.opacity = '1';
      placeBtn.style.cursor = 'pointer';
      if (orderMsg) orderMsg.innerHTML = '';
    }
  }

  // Bill Summary
  $('#sSub').textContent = inr(t.sub);
  $('#sDisc').textContent = '-' + inr(t.disc);
  $('#sFee').textContent = t.fee ? inr(t.fee) : T('free');
  $('#sTotal').textContent = inr(t.total);

  // Live status update for coupon code box
  const msgEl = $('#couponMsg');
  if (st.code && msgEl) {
    if (st.minOrder > 0 && t.sub < st.minOrder) {
      msgEl.style.color = '#ef4444';
      msgEl.textContent = `Minimum order ₹${st.minOrder} required`;
    } else if (t.disc > 0) {
      const discountLabel = st.discountType === 'flat' ? `₹${st.discountVal}` : `${st.discountVal || st.pct}%`;
      msgEl.style.color = 'var(--primary)';
      msgEl.textContent = `✓ ${discountLabel} OFF applied successfully!`;
    }
  }
}

// Render Delivery ETA
function renderEta() {
  const e = $('#eta');
  const locVal = $('#locVal');
  const locLabel = $('#locLabel');

  if (!st.eta) {
    if (e) e.hidden = true;
    if (locVal) locVal.textContent = 'Set Pincode for ETA';
    return;
  }

  if (e) {
    e.hidden = false;
    e.innerHTML = `<span>🚚 <strong>${esc(st.eta.label || 'Express Delivery')}:</strong> ${T('deliveryIn')} ${st.eta.min}-${st.eta.max} ${T('days')}</span>`;
  }

  if (locVal) locVal.textContent = `${localStorage.pin || ''} (${st.eta.min}-${st.eta.max} Days)`;
  if (locLabel) locLabel.textContent = `Deliver to: ${st.eta.zone.toUpperCase()}`;
}

// Check Pincode ETA
async function checkPin(pinToTest) {
  const pin = (pinToTest || $('#modalPinInput').value || '').trim();
  if (!/^[1-9]\d{5}$/.test(pin)) {
    st.eta = null;
    renderEta();
    throw new Error(T('invalidPin'));
  }

  st.eta = await api('/api/delivery/' + pin);
  localStorage.pin = pin;
  renderEta();
  showToast(`Delivery estimate updated for ${pin}`);
  return st.eta;
}

// Open/Close Cart
function openCart() {
  const panel = $('#cartPanel') || $('#cartDrawer') || document.querySelector('.panel');
  if (panel) panel.hidden = false;
  const overlay = $('#cartOverlay') || document.querySelector('.cart-overlay');
  if (overlay) overlay.hidden = false;
  document.body.style.overflow = 'hidden';
  renderCart();
}

function closeCart() {
  const panel = $('#cartPanel') || $('#cartDrawer') || document.querySelector('.panel');
  if (panel) panel.hidden = true;
  const overlay = $('#cartOverlay') || document.querySelector('.cart-overlay');
  if (overlay) overlay.hidden = true;
  document.body.style.overflow = '';
}

// Event Listeners for Cart
$('#cartBtn').onclick = openCart;
$('#closeCart').onclick = closeCart;
$('#cartOverlay').onclick = closeCart;

// Modals
$('#closeModal').onclick = () => $('#modal').hidden = true;
$('#modal').onclick = e => { if (e.target.id === 'modal') $('#modal').hidden = true; };

// Location / Pincode Modal
$('#locationPill').onclick = () => {
  $('#modalPinInput').value = localStorage.pin || '';
  $('#modalPinFeedback').textContent = '';
  $('#pinModal').hidden = false;
};
$('#closePinModal').onclick = () => $('#pinModal').hidden = true;
$('#pinModal').onclick = e => { if (e.target.id === 'pinModal') $('#pinModal').hidden = true; };

$('#modalPinCheckBtn').onclick = async () => {
  const feedback = $('#modalPinFeedback');
  try {
    const res = await checkPin();
    feedback.style.color = 'var(--primary)';
    feedback.innerHTML = `✓ <strong>${res.label}</strong>: Estimated delivery in ${res.min} to ${res.max} days.`;
    setTimeout(() => { $('#pinModal').hidden = true; }, 1400);
  } catch (err) {
    feedback.style.color = '#ef4444';
    feedback.textContent = err.message;
  }
};

// Search handling (Blinkit Live Search)
$('#search')?.addEventListener('input', handleSearchInput);

$('#clearSearch')?.addEventListener('click', () => {
  $('#search').value = '';
  $('#clearSearch').hidden = true;
  if (st.prevView === 'category' && st.cat) {
    openCategory(st.cat, st.sub);
  } else {
    goToHome();
  }
});

// Blinkit Navigation Back & Reset Buttons
$('#catBackToHomeBtn')?.addEventListener('click', goToHome);

$('#searchBackBtn')?.addEventListener('click', () => {
  if (st.prevView === 'category' && st.cat) {
    openCategory(st.cat, st.sub);
  } else {
    goToHome();
  }
});

$('#searchClearBtn')?.addEventListener('click', () => {
  $('#search').value = '';
  $('#clearSearch').hidden = true;
  if (st.prevView === 'category' && st.cat) {
    openCategory(st.cat, st.sub);
  } else {
    goToHome();
  }
});

$('#searchEmptyBackBtn')?.addEventListener('click', goToHome);

$('#logoBtn')?.addEventListener('click', () => {
  st.view = 'gateway';
  setPortalMode('gateway');
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

// Filter & Sort Toolbar Handlers
const sortSelect = $('#sortSelect');
if (sortSelect) {
  sortSelect.onchange = e => {
    st.sort = e.target.value;
    renderProducts();
  };
}

const priceChips = $('#priceChips');
if (priceChips) {
  priceChips.querySelectorAll('button').forEach(btn => {
    btn.onclick = () => {
      priceChips.querySelectorAll('button').forEach(b => b.classList.remove('on'));
      btn.classList.add('on');
      st.priceRange = btn.dataset.price;
      renderProducts();
    };
  });
}

const stockOnly = $('#stockOnly');
if (stockOnly) {
  stockOnly.onchange = e => {
    st.stockOnly = e.target.checked;
    renderProducts();
  };
}

const resetFiltersBtn = $('#resetFiltersBtn');
if (resetFiltersBtn) {
  resetFiltersBtn.onclick = () => {
    st.sort = 'featured';
    if (sortSelect) sortSelect.value = 'featured';
    st.priceRange = 'all';
    if (priceChips) {
      priceChips.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.price === 'all'));
    }
    st.stockOnly = false;
    if (stockOnly) stockOnly.checked = false;
    $('#search').value = '';
    renderProducts();
    showToast('Filters reset to default');
  };
}

const resetBtn = $('#resetSearchBtn');
if (resetBtn) resetBtn.onclick = () => {
  $('#search').value = '';
  if (resetFiltersBtn) resetFiltersBtn.click();
};

// Language Selection Switcher
$('#lang').onchange = e => {
  lang = e.target.value;
  localStorage.lang = lang;
  applyLang();
  showToast(`Language switched to ${I18N[lang]._n}`);
};

// Coupon Handling
$('#applyBtn').onclick = async () => {
  const code = ($('#coupon').value || '').trim();
  const msgEl = $('#couponMsg');
  if (!code) return;

  try {
    const r = await api('/api/coupon', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code })
    });

    // Safely extract discount percentage/amount and minimum order requirement across all property names
    const discountVal = Number(r.discount_percent || r.discount || r.discount_value || r.value || r.percent || 0);
    const minOrder = Number(r.min_order || r.min_amount || r.min_order_amount || 0);
    const discountType = (r.discount_type || r.type || (discountVal <= 100 ? 'percent' : 'flat'));

    // Check if itemTotal >= minOrder
    const itemTotal = Object.values(cart).reduce((sum, item) => sum + (Number(item.p.price) || 0) * (Number(item.qty) || 0), 0);

    if (minOrder > 0 && itemTotal < minOrder) {
      st.pct = 0;
      st.discountVal = 0;
      st.code = '';
      st.minOrder = minOrder;
      msgEl.style.color = '#ef4444';
      msgEl.textContent = `Minimum order ₹${minOrder} required`;
      showToast(`Minimum order ₹${minOrder} required`, 'error');
      renderCart();
      return;
    }

    st.pct = discountVal;
    st.discountVal = discountVal;
    st.discountType = discountType;
    st.minOrder = minOrder;
    st.code = (r.code || code).toUpperCase();

    const discountLabel = discountType === 'flat' ? `₹${discountVal}` : `${discountVal}%`;
    msgEl.style.color = 'var(--primary)';
    msgEl.textContent = `✓ ${discountLabel} OFF applied successfully!`;
    showToast(`Coupon ${st.code} Applied (${discountLabel} OFF)`, 'success');
  } catch (e) {
    st.pct = 0;
    st.discountVal = 0;
    st.code = '';
    st.minOrder = 0;
    msgEl.style.color = '#ef4444';
    msgEl.textContent = e.message || 'Invalid or expired coupon code';
    showToast(e.message || 'Invalid coupon', 'error');
  }
  renderCart();
};

// Order Tracking Modal Handlers
function openTrackModal() {
  $('#trackInput').value = '';
  const phoneEl = $('#trackPhoneInput');
  if (phoneEl) phoneEl.value = (customerUser && customerUser.phone) ? customerUser.phone : '';
  $('#trackResults').innerHTML = '';
  $('#trackModal').hidden = false;
}
$('#openTrackBtn').onclick = openTrackModal;
const footerTrack = $('#footerTrackLink');
if (footerTrack) footerTrack.onclick = openTrackModal;
$('#closeTrackModal').onclick = () => $('#trackModal').hidden = true;
$('#trackModal').onclick = e => { if (e.target.id === 'trackModal') $('#trackModal').hidden = true; };

$('#trackSubmitBtn').onclick = async () => {
  const q = ($('#trackInput').value || '').trim();
  const phone = (($('#trackPhoneInput') && $('#trackPhoneInput').value) || '').replace(/\D/g, '').slice(-10);
  const resEl = $('#trackResults');
  if (!q || phone.length !== 10) {
    resEl.innerHTML = '<p style="color:#ef4444">Enter both Order ID and the registered 10-digit mobile number.</p>';
    return;
  }

  resEl.innerHTML = '<p>Searching orders...</p>';
  try {
    const orders = await api('/api/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: q, phone })
    });
    resEl.innerHTML = orders.map(o => {
      const normStatus = (o.order_status || o.status || 'placed').toLowerCase();
      const stepMap = { placed: 1, packed: 2, shipped: 3, delivered: 4, confirmed: 2, pending: 1, cancelled: 0 };
      const curStep = stepMap[normStatus] || 1;

      return `
        <div class="track-card-item">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <strong>Order #${o.id}</strong>
            <span class="badge-pill" style="text-transform:capitalize">${esc(o.order_status || o.status || 'Placed')}</span>
          </div>
          <div style="font-size:12px;color:var(--text-muted);margin:4px 0">
            Placed on ${new Date(o.created_at).toLocaleDateString()} • Amount: ${inr(o.total)} • Payment: <b>${esc((o.payment_method || 'COD').toUpperCase())} (${esc(o.payment_status || 'Pending')})</b>
          </div>
          <div style="font-size:12.5px;margin-bottom:8px">
            ETA: <strong>${esc(o.eta_text || '2-5 days')}</strong>
          </div>

          <div class="track-steps">
            <div class="track-step ${${curStep >= 1 ? 'done' : ''}">
              <div class="step-dot">1</div>
              <span class="step-label">Placed</span>
            </div>
            <div class="track-step ${${curStep >= 2 ? 'done' : ''}">
              <div class="step-dot">2</div>
              <span class="step-label">Packed</span>
            </div>
            <div class="track-step ${${curStep >= 3 ? 'done' : ''}">
              <div class="step-dot">3</div>
              <span class="step-label">Shipped</span>
            </div>
            <div class="track-step ${${curStep >= 4 ? 'done' : ''}">
              <div class="step-dot">4</div>
              <span class="step-label">Delivered</span>
            </div>
          </div>

          ${o.delivery_pin  `
            <div style="margin:14px 0 8px 0; padding:12px 14px; background:#ecfdf5; border:1.5px dashed #059669; border-radius:10px; text-align:center;">
              <div style="font-size:11px; font-weight:700; text-transform:uppercase; color:#047857; letter-spacing:0.5px;">Your 4-Digit Delivery Verification PIN</div>
              <div style="font-size:26px; font-weight:800; letter-spacing:6px; color:#065f46; margin:4px 0;">${esc(o.delivery_pin)}</div>
              <div style="font-size:11.5px; color:#047857;">Share this PIN with the delivery executive only when you receive your package.</div>
            </div>
          ` : ''}

          <div style="font-size:11.5px;color:#15803d;margin-top:8px">
            100% Quality Checked &amp; Verified Packaging
          </div>
        </div>
      `;
    }).join('');
  } catch (err) {
    resEl.innerHTML = `<p style="color:#ef4444">${esc(err.message)}</p>`;
  }
};

// Checkout & Order Submission
$('#checkout').onsubmit = async ev => {
  ev.preventDefault();
  const msg = $('#orderMsg');
  msg.textContent = '';

  const items = Object.entries(cart).map(([id, c]) => {
    const colorLabel = c.color && c.color.toLowerCase() !== 'default' ? ` [${c.color}]` : '';
    const variantLabel = c.size ? ` (${c.size})` : (c.variant  ` (${c.variant})` : '');
    return { 
      id: +id, 
      qty: c.qty, 
      size: c.size || '',
      color: c.color || 'Default',
      variant: c.variant || (c.size  (c.size + (c.color && c.color !== 'Default' ? ' - ' + c.color : '')) : (c.p  c.p.unit : 'Standard')),
      name: (c.p  c.p.name : `Product #${id}`) + colorLabel + variantLabel,
      price: c.p  c.p.price : 0
    };
  });
  if (!items.length) {
    msg.textContent = T('empty');
    return;
  }

  const pin = localStorage.pin || prompt('Please enter your 6-digit Delivery Pincode:') || '';
  if (!/^[1-9]\d{5}$/.test(pin.trim())) {
    msg.textContent = T('invalidPin');
    $('#modalPinInput').value = '';
    $('#pinModal').hidden = false;
    return;
  }

  const cName = $('#cName').value.trim();
  const cPhone = $('#cPhone').value.trim();
  const cAddr = $('#cAddr').value.trim();

  const submitBtn = $('#placeOrderBtn');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Placing Order (COD)...';

  try {
    const o = await api('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items,
        coupon: st.code,
        method: 'cod',
        customer: { name: cName, phone: cPhone, address: cAddr, pincode: pin }
      })
    });

    showOrderSuccess(o);
  } catch (e) {
    msg.textContent = e.message;
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = T('placeOrder');
  }
};

// Show Order Success Celebration Modal
function showOrderSuccess(o) {
  cart = {};
  localStorage.cart = '{}';
  renderCart();
  renderProducts();
  closeCart();

  $('#successOrderId').textContent = `Order Reference: #${o.order_id}`;
  $('#successDetailsCard').innerHTML = `
    <div><strong>Payable Amount:</strong> ${inr(o.total)}</div>
    <div><strong>Payment Method:</strong> CASH ON DELIVERY (COD) (${o.payment_status || 'Pending'})</div>
    <div><strong>Delivery ETA:</strong> ${o.eta ? `${o.eta.min}-${o.eta.max} Days (${esc(o.eta.label || '')})` : '3-5 Days'}</div>
    ${o.delivery_pin  `
      <div style="margin:14px 0 10px 0; padding:12px; background:#ecfdf5; border:1.5px dashed #059669; border-radius:10px; text-align:center;">
        <div style="font-size:11px; font-weight:700; text-transform:uppercase; color:#047857; letter-spacing:0.5px;">Your 4-Digit Delivery Verification PIN</div>
        <div style="font-size:28px; font-weight:800; letter-spacing:6px; color:#065f46; margin:4px 0;">${esc(o.delivery_pin)}</div>
        <div style="font-size:11.5px; color:#047857;">Share this PIN with the delivery executive only when you receive your package.</div>
      </div>
    ` : ''}
    <div style="margin-top:6px;color:#15803d">
      Dispatched safely with 100% genuine quality packaging. Pay cash upon delivery.
    </div>
  `;

  const waBtn = $('#successWhatsappBtn');
  if (waBtn) waBtn.style.display = 'none';

  $('#closeSuccessBtn').onclick = () => {
    $('#successModal').hidden = true;
  };

  $('#successModal').hidden = false;
  showToast(`Order #${o.order_id} successfully confirmed!`);
}

// ==========================================
// WISHLIST FUNCTIONALITY
// ==========================================
function updateWishlistBadge() {
  const count = wishlist.length;
  const countEl = $('#wishlistCount');
  const modalCountEl = $('#wishlistModalCount');
  if (countEl) countEl.textContent = count;
  if (modalCountEl) modalCountEl.textContent = count;
}

function toggleWishlist(productId) {
  const p = st.products.find(x => x.id === productId);
  if (!p) return;
  const idx = wishlist.findIndex(x => x.id === productId);
  if (idx >= 0) {
    wishlist.splice(idx, 1);
    showToast('Removed from Wishlist', 'info');
  } else {
    wishlist.push({ id: p.id, name: p.name, price: p.price, mrp: p.mrp, image: p.image, unit: p.unit });
    showToast('Added to Wishlist ❤️', 'success');
  }
  localStorage.setItem('aashvi_wishlist', JSON.stringify(wishlist));
  updateWishlistBadge();
  renderProducts();
  renderWishlistModal();
}

function renderWishlistModal() {
  const container = $('#wishlistItemsList');
  if (!container) return;
  if (!wishlist || wishlist.length === 0) {
    container.innerHTML = `
      <div style="text-align:center; padding:36px 16px; color:#64748b;">
        <div style="font-size:44px; margin-bottom:10px;">🤍</div>
        <div style="font-weight:700; font-size:16px; color:#0f172a;">Your Wishlist is Empty</div>
        <p style="font-size:13px; margin-top:4px;">Tap the heart icon on any product to save it here for later.</p>
      </div>
    `;
    return;
  }
  container.innerHTML = wishlist.map(item => `
    <div style="display:flex; align-items:center; gap:12px; padding:12px; border-bottom:1px solid #f1f5f9;">
      <img src="${item.image || 'https://via.placeholder.com/50'}" style="width:52px; height:52px; border-radius:8px; object-fit:cover;">
      <div style="flex:1;">
        <div style="font-weight:700; font-size:13.5px; color:#0f172a;">${esc(item.name)}</div>
        <div style="font-size:13px; color:#059669; font-weight:800; margin-top:2px;">₹${item.price} <del style="color:#94a3b8; font-size:11px; margin-left:4px;">₹${item.mrp || ''}</del></div>
      </div>
      <button class="btn-add" style="padding:6px 14px; font-size:12.5px; font-weight:700;" onclick="addWishlistToCart(${item.id})">+ Cart</button>
      <button class="btn-wishlist-remove" style="background:#fee2e2; border:none; color:#ef4444; border-radius:8px; padding:6px 12px; cursor:pointer; font-size:13px; font-weight:700; display:inline-flex; align-items:center; gap:4px;" onclick="toggleWishlist(${item.id})" title="Remove from Wishlist">
        🗑️ Remove
      </button>
    </div>
  `).join('');
}

window.addWishlistToCart = function(id) {
  changeQuantity(id, 1);
  showToast('Moved to Cart 🛍️', 'success');
};

$('#openWishlistBtn')?.addEventListener('click', () => {
  renderWishlistModal();
  $('#wishlistModal').style.display = 'flex';
});

$('#closeWishlistBtn')?.addEventListener('click', () => {
  $('#wishlistModal').style.display = 'none';
});

// ==========================================
// CUSTOMER AUTH & MY ACCOUNT FUNCTIONALITY
// ==========================================
let accountChatPollTimer = null;
let signupSessionId = '';
let signupEmailVerified = false;
let signupPhoneVerified = false;
let forgotResetToken = '';
let forgotIdentifierValue = '';

function setAuthAlert(msg, type='error') {
  const el = $('#customerAuthAlert');
  if (!el) return;
  el.style.display = msg ? 'block' : 'none';
  el.textContent = msg || '';
  el.style.background = type === 'success' ? '#ecfdf5' : (type === 'info'  '#eff6ff' : '#fee2e2');
  el.style.color = type === 'success' ? '#166534' : (type === 'info'  '#1d4ed8' : '#ef4444');
  el.style.border = '1px solid ' + (type === 'success' ? '#bbf7d0' : (type === 'info'  '#bfdbfe' : '#fecaca'));
}

function showAuthPanel(panel) {
  const login = $('#customerLoginForm');
  const signup = $('#customerSignupForm');
  const forgot = $('#customerForgotPanel');
  const logged = $('#customerLoggedInView');
  const title = $('#authModalTitle');
  [login, signup, forgot, logged].forEach(el => { if (el) el.style.display = 'none'; });
  setAuthAlert('');
  if (panel === 'login') { if (login) login.style.display = 'block'; if (title) title.textContent = 'Customer Login'; }
  if (panel === 'signup') { if (signup) signup.style.display = 'block'; if (title) title.textContent = 'Create Account (Sign Up)'; resetSignupUi(); }
  if (panel === 'forgot') { if (forgot) forgot.style.display = 'block'; if (title) title.textContent = 'Reset Password'; resetForgotUi(); }
  if (panel === 'account') { if (logged) logged.style.display = 'block'; if (title) title.textContent = 'My Account (Orders & Consultations)'; }
}

function resetSignupUi() {
  signupSessionId = ''; signupEmailVerified = false; signupPhoneVerified = false;
  $('#signupStepDetails').style.display = 'block';
  $('#signupStepOtp').style.display = 'none';
  $('#signupEmailStatus').textContent = 'Pending'; $('#signupEmailStatus').style.color = '#b45309';
  $('#signupPhoneStatus').textContent = 'Pending'; $('#signupPhoneStatus').style.color = '#b45309';
  $('#signupEmailOtpInput').value = ''; $('#signupPhoneOtpInput').value = '';
  $('#signupEmailDevHint').style.display = 'none'; $('#signupPhoneDevHint').style.display = 'none';
  $('#signupEmailMasked').textContent = ''; $('#signupPhoneMasked').textContent = '';
}
function resetForgotUi() {
  forgotResetToken = ''; forgotIdentifierValue = '';
  $('#forgotStepRequest').style.display = 'block';
  $('#forgotStepVerify').style.display = 'none';
  $('#forgotStepReset').style.display = 'none';
  $('#forgotOtpInput').value = ''; $('#forgotNewPassword').value = ''; $('#forgotConfirmPassword').value = '';
  $('#forgotDevHint').style.display = 'none'; $('#forgotDevHint').textContent = '';
}

function updateCustomerAuthUI() {
  const statusEl = $('#customerAuthStatusText');
  if (!statusEl) return;
  if (customerUser && customerUser.name) {
    statusEl.textContent = 'Hi, ' + customerUser.name.split(' ')[0] + '  My Account';
  } else {
    statusEl.textContent = 'Sign Up / Login';
  }
}

$('#openCustomerAuthBtn')?.addEventListener('click', () => {
  const modal = $('#customerAuthModal');
  if (customerUser && customerUser.name && customerToken) {
    showAuthPanel('account');
    $('#customerLoggedInName').textContent = 'Welcome, ' + customerUser.name;
    $('#customerLoggedInPhone').textContent = ` ${customerUser.phone || ''}${customerUser.email ? '     ' + customerUser.email : ''}`;
    loadMyAccountDashboard();
  } else {
    showAuthPanel('login');
  }
  modal.style.display = 'flex';
});

$('#closeCustomerAuthBtn')?.addEventListener('click', () => {
  if (accountChatPollTimer) clearInterval(accountChatPollTimer);
  $('#customerAuthModal').style.display = 'none';
});

$('#toggleToSignup')?.addEventListener('click', (e) => { e.preventDefault(); showAuthPanel('signup'); });
$('#toggleToLogin')?.addEventListener('click', (e) => { e.preventDefault(); showAuthPanel('login'); });
// handle any extra toggle links (forgot panel)
document.addEventListener('click', (e) => {
  const a = e.target.closest('#backToLoginFromForgot');
  if (a) { e.preventDefault(); showAuthPanel('login'); }
});
$('#forgotPasswordLink')?.addEventListener('click', (e) => { e.preventDefault(); showAuthPanel('forgot'); });

$$('.myacc-tab').forEach(tabBtn => {
  tabBtn.addEventListener('click', () => {
    $$('.myacc-tab').forEach(b => b.classList.remove('active'));
    tabBtn.classList.add('active');
    const target = tabBtn.dataset.acctab;
    $('#myAccOrdersTab').style.display = target === 'myAccOrdersTab' ? 'block' : 'none';
    $('#myAccConsultsTab').style.display = target === 'myAccConsultsTab' ? 'block' : 'none';
  });
});

$('#refreshMyAccountBtn')?.addEventListener('click', loadMyAccountDashboard);

async function loadMyAccountDashboard() {
  if (!customerToken) return;
  const ordersEl = $('#myAccountOrdersList');
  const consultsEl = $('#myAccountConsultsList');
  try {
    const data = await api('/api/customer/account');
    const orders = data.orders || [];
    const consults = data.consultations || [];
    if ($('#myAccOrdersCount')) $('#myAccOrdersCount').textContent = orders.length;
    if ($('#myAccConsultsCount')) $('#myAccConsultsCount').textContent = consults.length;
    if (ordersEl) {
      if (!orders.length) {
        ordersEl.innerHTML = '<div style="text-align:center; padding:24px; color:#64748b;">No e-commerce orders placed with this phone number yet.</div>';
      } else {
        ordersEl.innerHTML = orders.map(o => `
          <div style="border:1px solid #e2e8f0; border-radius:12px; padding:14px; margin-bottom:10px; background:#f8fafc;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:6px;">
              <b style="color:#0f172a;">Order #${o.id}</b>
              <span style="background:#dcfce7; color:#15803d; padding:3px 10px; border-radius:99px; font-size:11.5px; font-weight:800;">${esc(o.order_status || o.status || 'Placed')}</span>
            </div>
            <div style="font-size:13px; color:#334155; margin-bottom:4px;"><strong>Total:</strong> ${inr(o.total)} (${esc(o.payment_method || 'COD')}  ${esc(o.payment_status || 'Pending')})</div>
            ${o.delivery_pin ? `<div style="font-size:12.5px; color:#047857; font-weight:800; background:#ecfdf5; display:inline-block; padding:4px 10px; border-radius:8px; border:1px dashed #10b981;">Delivery PIN: ${esc(o.delivery_pin)}</div>` : ''}
          </div>`).join('');
      }
    }
    if (consultsEl) {
      if (!consults.length) {
        consultsEl.innerHTML = `<div style="text-align:center; padding:24px; color:#64748b;"><p>No consultancy bookings found for your phone yet.</p><button type="button" onclick="$('#customerAuthModal').style.display='none'; setPortalMode('consultancy'); $('#consultBookingSection').scrollIntoView({behavior:'smooth'});" style="margin-top:10px; background:#0b7a48; color:#fff; border:none; padding:8px 16px; border-radius:8px; font-weight:700; cursor:pointer;">Book a Consultation</button></div>`;
      } else {
        consultsEl.innerHTML = consults.map(c => {
          const isApproved = c.status !== 'Pending Approval';
          const isDone = c.status === 'Session Done';
          return `
            <div style="border:1.5px solid #cbd5e1; border-radius:14px; padding:14px; margin-bottom:12px; background:#fff;">
              <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:6px;">
                <b style="color:#2563eb; font-size:14.5px;">${esc(c.booking_code)}</b>
                <span style="background:${isDone ? '#dcfce7' : (isApproved  '#dbeafe' : '#fef3c7')}; color:${isDone ? '#15803d' : (isApproved  '#1d4ed8' : '#b45309')}; padding:3px 10px; border-radius:99px; font-size:11.5px; font-weight:800;">${esc(c.status)}</span>
              </div>
              <div style="font-size:13.5px; font-weight:700; color:#0f172a;">${esc(c.service_type)} ? ${esc(c.preferred_country)}</div>
              <div style="font-size:12.5px; color:#475569; margin-top:4px;">Progress Stage: <strong>${esc(c.progress_stage || 'Application Received')}</strong> ? Paid: ?${c.fee_paid}</div>
              ${c.assigned_consultant_name ? `<div style="font-size:12.5px; color:#0b7a48; font-weight:700; margin-top:6px;">Assigned Consultant: ${esc(c.assigned_consultant_name)} (@${esc(c.assigned_consultant_username)})</div>` : `<div style="font-size:12px; color:#b45309; margin-top:6px;">Awaiting Dr. Mukul / Admin approval &amp; consultant assignment</div>`}
              ${isDone ? `<div style="margin-top:8px; color:#15803d; font-weight:800; font-size:12.5px;"> Session Completed Successfully</div>` : ''}
              ${isApproved ? `<div style="margin-top:10px;"><button type="button" onclick="openAccountConsultChat('${esc(c.booking_code)}', '${esc(c.phone)}')" style="background:#0b7a48; color:#fff; border:none; padding:7px 14px; border-radius:8px; font-size:12.5px; font-weight:700; cursor:pointer;">${${isDone ? 'View Archived Chat' : 'Chat with Your Consultant'}</button></div>` : ''}
            </div>`;
        }).join('');
      }
    }
  } catch (err) {
    if (ordersEl) ordersEl.innerHTML = `<div style="color:#ef4444; font-size:13px;">${esc(err.message)}</div>`;
  }
}

window.openAccountConsultChat = function(code, phone) {
  $('#customerAuthModal').style.display = 'none';
  setPortalMode('consultancy');
  if ($('#ctCodeInput')) $('#ctCodeInput').value = code;
  if ($('#ctPhoneInput')) $('#ctPhoneInput').value = phone;
  trackConsultBooking(code, phone);
  $('#consultTrackSection')?.scrollIntoView({ behavior: 'smooth' });
};

function applyCustomerSession(res) {
  customerUser = res.user;
  customerToken = res.token || '';
  localStorage.setItem('customerUser', JSON.stringify(customerUser));
  if (customerToken) localStorage.setItem('customerToken', customerToken);
  updateCustomerAuthUI();
}

// --- Login ---
$('#customerLoginForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const phone = $('#custLoginPhone').value.trim();
  const password = $('#custLoginPassword').value;
  setAuthAlert('');
  try {
    const res = await api('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, password }) });
    applyCustomerSession(res);
    showToast(`Welcome back, ${customerUser.name}!`, 'success');
    showAuthPanel('account');
    $('#customerLoggedInName').textContent = 'Welcome, ' + customerUser.name;
    $('#customerLoggedInPhone').textContent = ` ${customerUser.phone || ''}${customerUser.email ? '     ' + customerUser.email : ''}`;
    loadMyAccountDashboard();
  } catch (err) {
    setAuthAlert(err.message || 'Login failed');
  }
});

// --- Signup (2-step: details -> OTP verification for email + phone) ---
$('#customerSignupForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('#custSignupName').value.trim();
  const phone = $('#custSignupPhone').value.trim();
  const email = ($('#custSignupEmail')?.value || '').trim();
  const password = $('#custSignupPassword').value;
  setAuthAlert('');
  const btn = $('#signupSendOtpBtn');
  const old = btn.textContent; btn.disabled = true; btn.textContent = 'Sending OTPs...';
  try {
    const res = await api('/api/auth/signup/request-otp', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, phone, email, password })
    });
    signupSessionId = res.signup_session_id;
    signupEmailVerified = false; signupPhoneVerified = false;
    $('#signupStepDetails').style.display = 'none';
    $('#signupStepOtp').style.display = 'block';
    $('#signupEmailMasked').textContent = res.email?.masked ? '(' + res.email.masked + ')' : '';
    $('#signupPhoneMasked').textContent = res.phone?.masked ? '(' + res.phone.masked + ')' : '';
    // Dev fallback hints (shown only when provider not configured / fallback used)
    if (res.email && res.email.dev) { const el = $('#signupEmailDevHint'); el.style.display='block'; el.textContent = 'Dev mode: ' + (res.email.message || 'Email OTP logged on server console.'); }
    if (res.phone && res.phone.dev) { const el = $('#signupPhoneDevHint'); el.style.display='block'; el.textContent = 'Dev mode: ' + (res.phone.message || 'Phone OTP logged on server console.'); }
    setAuthAlert('OTPs sent. Please verify both Email and Phone to activate your account.', 'success');
  } catch (err) {
    setAuthAlert(err.message || 'Could not send OTPs');
  } finally { btn.disabled = false; btn.textContent = old; }
});

async function verifySignupOtp(channel) {
  if (!signupSessionId) { setAuthAlert('Signup session missing. Please start again.'); return; }
  const input = channel === 'email'  $('#signupEmailOtpInput') : $('#signupPhoneOtpInput');
  const otp = (input.value || '').trim();
  if (!/^\d{6}$/.test(otp)) { setAuthAlert('Enter a valid 6-digit ' + channel + ' OTP.'); return; }
  const btn = channel === 'email'  $('#verifyEmailOtpBtn') : $('#verifyPhoneOtpBtn');
  const old = btn.textContent; btn.disabled = true; btn.textContent = 'Verifying...';
  try {
    const res = await api('/api/auth/signup/verify-' + channel + '-otp', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signup_session_id: signupSessionId, otp })
    });
    if (channel === 'email') { signupEmailVerified = true; $('#signupEmailStatus').textContent = 'Verified ?'; $('#signupEmailStatus').style.color = '#15803d'; }
    if (channel === 'phone') { signupPhoneVerified = true; $('#signupPhoneStatus').textContent = 'Verified ?'; $('#signupPhoneStatus').style.color = '#15803d'; }
    setAuthAlert(res.message || (channel + ' verified.'), 'success');
  } catch (err) {
    setAuthAlert(err.message || 'OTP verification failed');
  } finally { btn.disabled = false; btn.textContent = old; }
}

$('#verifyEmailOtpBtn')?.addEventListener('click', () => verifySignupOtp('email'));
$('#verifyPhoneOtpBtn')?.addEventListener('click', () => verifySignupOtp('phone'));

async function resendSignupOtp(channel) {
  if (!signupSessionId) { setAuthAlert('Signup session missing. Please start again.'); return; }
  setAuthAlert('');
  try {
    const res = await api('/api/auth/signup/resend-otp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ signup_session_id: signupSessionId, channel }) });
    const hintEl = channel === 'email'  $('#signupEmailDevHint') : $('#signupPhoneDevHint');
    if (res.dev) { hintEl.style.display='block'; hintEl.textContent = 'Dev mode: ' + (res.message || 'OTP logged on server console.'); }
    setAuthAlert('A new ' + channel + ' OTP was sent.', 'success');
  } catch (err) { setAuthAlert(err.message || 'Could not resend OTP'); }
}
$('#resendEmailOtpBtn')?.addEventListener('click', () => resendSignupOtp('email'));
$('#resendPhoneOtpBtn')?.addEventListener('click', () => resendSignupOtp('phone'));

$('#backToSignupDetailsBtn')?.addEventListener('click', () => { resetSignupUi(); setAuthAlert(''); });

$('#completeSignupBtn')?.addEventListener('click', async () => {
  if (!signupSessionId) { setAuthAlert('Signup session missing. Please start again.'); return; }
  if (!signupEmailVerified || !signupPhoneVerified) { setAuthAlert('Please verify both Email OTP and Phone OTP first.'); return; }
  const btn = $('#completeSignupBtn'); const old = btn.textContent; btn.disabled = true; btn.textContent = 'Creating account...';
  try {
    const res = await api('/api/auth/signup/complete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ signup_session_id: signupSessionId }) });
    applyCustomerSession(res);
    resetSignupUi();
    showToast(`Account created! Welcome, ${customerUser.name}`, 'success');
    showAuthPanel('account');
    $('#customerLoggedInName').textContent = 'Welcome, ' + customerUser.name;
    $('#customerLoggedInPhone').textContent = ` ${customerUser.phone || ''}${customerUser.email ? '     ' + customerUser.email : ''}`;
    loadMyAccountDashboard();
  } catch (err) {
    setAuthAlert(err.message || 'Could not create account');
  } finally { btn.disabled = false; btn.textContent = old; }
});

// --- Forgot / Reset Password (customer-only storefront flow) ---
$('#sendForgotOtpBtn')?.addEventListener('click', async () => {
  const identifier = ($('#forgotIdentifierInput').value || '').trim();
  if (!identifier) { setAuthAlert('Enter your registered email or phone number.'); return; }
  const btn = $('#sendForgotOtpBtn'); const old = btn.textContent; btn.disabled = true; btn.textContent = 'Sending OTP...';
  setAuthAlert('');
  try {
    const res = await api('/api/auth/forgot-password/request-otp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier }) });
    forgotIdentifierValue = identifier;
    $('#forgotStepRequest').style.display = 'none';
    $('#forgotStepVerify').style.display = 'block';
    $('#forgotStepReset').style.display = 'none';
    $('#forgotMaskedTarget').textContent = res.masked || (res.channel === 'email' ? 'your email' : 'your phone');
    const hint = $('#forgotDevHint');
    if (res.dev) { hint.style.display = 'block'; hint.textContent = 'Dev mode: ' + (res.message || 'OTP logged on server console.'); }
    else { hint.style.display = 'none'; hint.textContent = ''; }
    setAuthAlert('OTP sent. Please check and enter it below.', 'success');
  } catch (err) { setAuthAlert(err.message || 'Could not send reset OTP'); }
  finally { btn.disabled = false; btn.textContent = old; }
});

$('#resendForgotOtpBtn')?.addEventListener('click', async () => {
  if (!forgotIdentifierValue) return $('#sendForgotOtpBtn').click();
  $('#forgotIdentifierInput').value = forgotIdentifierValue;
  return $('#sendForgotOtpBtn').click();
});

$('#verifyForgotOtpBtn')?.addEventListener('click', async () => {
  const otp = ($('#forgotOtpInput').value || '').trim();
  if (!/^\d{6}$/.test(otp)) { setAuthAlert('Enter a valid 6-digit OTP.'); return; }
  const btn = $('#verifyForgotOtpBtn'); const old = btn.textContent; btn.disabled = true; btn.textContent = 'Verifying...';
  setAuthAlert('');
  try {
    const res = await api('/api/auth/forgot-password/verify-otp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: forgotIdentifierValue, otp }) });
    forgotResetToken = res.reset_token || '';
    $('#forgotStepVerify').style.display = 'none';
    $('#forgotStepReset').style.display = 'block';
    setAuthAlert('OTP verified. Set your new password.', 'success');
  } catch (err) { setAuthAlert(err.message || 'OTP verification failed'); }
  finally { btn.disabled = false; btn.textContent = old; }
});

$('#submitResetPasswordBtn')?.addEventListener('click', async () => {
  const p1 = ($('#forgotNewPassword').value || '');
  const p2 = ($('#forgotConfirmPassword').value || '');
  if (p1.length < 6) { setAuthAlert('New password must be at least 6 characters.'); return; }
  if (p1 !== p2) { setAuthAlert('Passwords do not match.'); return; }
  if (!forgotResetToken) { setAuthAlert('Reset session missing. Please verify OTP again.'); return; }
  const btn = $('#submitResetPasswordBtn'); const old = btn.textContent; btn.disabled = true; btn.textContent = 'Resetting...';
  setAuthAlert('');
  try {
    const res = await api('/api/auth/forgot-password/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reset_token: forgotResetToken, new_password: p1 }) });
    // invalidate local session
    localStorage.removeItem('customerUser'); localStorage.removeItem('customerToken'); customerUser = null; customerToken = '';
    updateCustomerAuthUI();
    resetForgotUi();
    showAuthPanel('login');
    setAuthAlert(res.message || 'Password reset successful. Please login with your new password.', 'success');
    showToast('Password reset successful. Please login.', 'success');
  } catch (err) { setAuthAlert(err.message || 'Could not reset password'); }
  finally { btn.disabled = false; btn.textContent = old; }
});

$('#customerLogoutBtn')?.addEventListener('click', () => {
  if (accountChatPollTimer) clearInterval(accountChatPollTimer);
  localStorage.removeItem('customerUser');
  localStorage.removeItem('customerToken');
  customerUser = null;
  customerToken = '';
  updateCustomerAuthUI();
  $('#customerAuthModal').style.display = 'none';
  showToast('Logged out successfully', 'info');
});

// ==========================================
// GATEWAY, CONSULTANCY & LIVE CHAT PORTAL
// ==========================================
let consultancyFeesCfg = {
  ug_fee: 1499,
  pg_fee: 1999,
  tourist_fee: 999,
  inquiry_email: 'consult@aashvihub.com',
  upi_id: 'aashvihub@upi'
};
let studentChatPollTimer = null;
let activeTrackCode = '';
let activeTrackPhone = '';

function getFeeForService(serviceType) {
  const s = String(serviceType || '').toLowerCase();
  if (s.includes('master') || s.includes('pg')) return Number(consultancyFeesCfg.pg_fee || 1999);
  if (s.includes('tourist') || s.includes('travel')) return Number(consultancyFeesCfg.tourist_fee || 999);
  return Number(consultancyFeesCfg.ug_fee || 1499);
}

async function loadConsultancyFees() {
  try {
    const cfg = await api('/api/consultancy/fees');
    consultancyFeesCfg = cfg;
    if ($('#feeDisplayUg')) $('#feeDisplayUg').textContent = inr(cfg.ug_fee);
    if ($('#feeDisplayPg')) $('#feeDisplayPg').textContent = inr(cfg.pg_fee);
    if ($('#feeDisplayTourist')) $('#feeDisplayTourist').textContent = inr(cfg.tourist_fee);
    if ($('#consultInquiryEmailDisplay')) $('#consultInquiryEmailDisplay').textContent = cfg.inquiry_email || 'consult@aashvihub.com';
    if ($('#consultEmailLink')) {
      $('#consultEmailLink').textContent = cfg.inquiry_email || 'consult@aashvihub.com';
      $('#consultEmailLink').href = `mailto:${cfg.inquiry_email || 'consult@aashvihub.com'}`;
    }
    if ($('#consultUpiDisplay')) $('#consultUpiDisplay').textContent = cfg.upi_id || 'aashvihub@upi';
    updateBookingDynamicFee();
  } catch (e) {}
}

function updateBookingDynamicFee() {
  const sel = $('#cbServiceType');
  if (!sel) return;
  const fee = getFeeForService(sel.value);
  if ($('#bookingDynamicFee')) $('#bookingDynamicFee').textContent = inr(fee);
  if ($('#payBoxAmount')) $('#payBoxAmount').textContent = inr(fee);
}

window.selectServiceAndBook = function(serviceName) {
  setPortalMode('consultancy');
  const sel = $('#cbServiceType');
  if (sel) sel.value = serviceName;
  updateBookingDynamicFee();
  $('#consultBookingSection')?.scrollIntoView({ behavior: 'smooth' });
};

$$('.mode-pill-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.mode;
    st.view = mode;
    setPortalMode(mode);
    if (mode === 'home' && !st.products.length) loadHomeProducts();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
});

$('#gwBookConsultBtn')?.addEventListener('click', () => {
  st.view = 'consultancy';
  setPortalMode('consultancy');
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

$('#gwExploreStoreBtn')?.addEventListener('click', () => {
  goToHome();
});

$('#gwTrackConsultBtn')?.addEventListener('click', () => {
  st.view = 'consultancy';
  setPortalMode('consultancy');
  setTimeout(() => { $('#consultTrackSection')?.scrollIntoView({ behavior: 'smooth' }); }, 80);
});

$('#openBookingFormBtn')?.addEventListener('click', () => {
  $('#consultBookingSection')?.scrollIntoView({ behavior: 'smooth' });
});

$('#jumpToTrackerBtn')?.addEventListener('click', () => {
  $('#consultTrackSection')?.scrollIntoView({ behavior: 'smooth' });
});

$('#cbServiceType')?.addEventListener('change', updateBookingDynamicFee);

$('#consultBookingForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#cbSubmitBtn');
  const msgEl = $('#consultBookingMsg');
  const successEl = $('#consultSuccessBanner');
  msgEl.innerHTML = '';
  btn.disabled = true;
  btn.textContent = 'Confirming Booking...';

  const payload = {
    full_name: $('#cbFullName').value.trim(),
    age: $('#cbAge').value,
    phone: $('#cbPhone').value.trim(),
    email: $('#cbEmail').value.trim(),
    city_state: $('#cbCityState').value.trim(),
    highest_qualification: $('#cbQualification').value.trim(),
    score_cgpa: $('#cbScore').value.trim(),
    passing_year: $('#cbPassingYear').value.trim(),
    preferred_country: $('#cbCountry').value,
    service_type: $('#cbServiceType').value,
    payment_ref: $('#cbPaymentRef').value.trim()
  };

  try {
    const res = await api('/api/consultations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const c = res.consultation;
    if (successEl) {
      successEl.hidden = false;
      successEl.innerHTML = `
        <h4 style="margin:0 0 6px 0; font-size:17px;">🎉 Consultation Booked &amp; Payment Recorded!</h4>
        <p style="margin:0 0 8px 0; font-size:14px;">Your Unique Booking ID: <strong style="font-size:16px; color:#0b7a48;">${esc(c.booking_code)}</strong> (Fee Paid: ${inr(c.fee_paid)} • Status: ${esc(c.status)})</p>
        <p style="margin:0; font-size:13px;">Once Dr. Mukul / Admin approves and assigns your consultant, your live chat box below will unlock automatically!</p>
      `;
    }
    $('#consultBookingForm').reset();
    updateBookingDynamicFee();
    if ($('#ctCodeInput')) $('#ctCodeInput').value = c.booking_code;
    if ($('#ctPhoneInput')) $('#ctPhoneInput').value = c.phone;
    await trackConsultBooking(c.booking_code, c.phone);
    showToast(`Booking ${c.booking_code} confirmed!`, 'success');
  } catch (err) {
    msgEl.innerHTML = `<div style="color:#dc2626; font-weight:700; font-size:13px;">${esc(err.message)}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = '✓ Confirm Payment & Get Booking ID';
  }
});

$('#consultTrackForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = ($('#ctCodeInput').value || '').trim().toUpperCase();
  const phone = ($('#ctPhoneInput').value || '').trim();
  await trackConsultBooking(code, phone);
});

async function trackConsultBooking(code, phone) {
  const resEl = $('#consultTrackerResult');
  if (!resEl) return;
  resEl.innerHTML = '<div style="padding:14px; color:#64748b;">Checking consultation status...</div>';
  try {
    const data = await api('/api/consultations/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, phone })
    });
    activeTrackCode = data.consultation.booking_code;
    activeTrackPhone = phone;
    renderConsultTrackerCard(data.consultation, data.messages || [], true);
  } catch (err) {
    resEl.innerHTML = `<div style="color:#dc2626; font-weight:700; padding:12px; background:#fef2f2; border:1px solid #fecaca; border-radius:10px;">${esc(err.message)}</div>`;
  }
}

function renderConsultTrackerCard(c, messages, startPolling = false) {
  const resEl = $('#consultTrackerResult');
  if (!resEl) return;

  const stepsOrder = ['Pending Approval', 'Approved & Assigned', 'In Progress', 'Session Done'];
  const curIdx = stepsOrder.indexOf(c.status);
  const isApproved = curIdx >= 1;
  const isDone = c.status === 'Session Done';

  resEl.innerHTML = `
    <div class="tracker-card">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
        <div>
          <span style="background:#eff6ff; color:#1d4ed8; font-weight:800; padding:4px 10px; border-radius:8px; font-size:13px;">${esc(c.booking_code)}</span>
          <strong style="font-size:17px; margin-left:8px; color:#0f172a;">${esc(c.full_name)}</strong>
        </div>
        <span style="background:${isDone ? '#dcfce7' : (isApproved  '#dbeafe' : '#fef3c7')}; color:${isDone ? '#15803d' : (isApproved  '#1d4ed8' : '#b45309')}; font-weight:800; padding:5px 12px; border-radius:99px; font-size:12.5px;">
          ${esc(c.status)}
        </span>
      </div>

      <div style="font-size:13.5px; color:#334155; margin-top:8px;">
        <strong>Service:</strong> ${esc(c.service_type)} • <strong>Country:</strong> ${esc(c.preferred_country)} • <strong>Progress Stage:</strong> <span style="color:#0b7a48; font-weight:800;">${esc(c.progress_stage || 'Application Received')}</span>
      </div>

      <div class="tracker-steps">
        ${stepsOrder.map((stLabel, idx) => `
          <div class="t-step ${${idx <= curIdx ? 'done' : ''}">${${idx <= curIdx ? '✓ ' : ''}${stLabel}</div>
        `).join('')}
      </div>

      ${isApproved  `
        <div style="background:#ecfdf5; border:1px solid #86efac; border-radius:12px; padding:12px 14px; margin-bottom:10px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
          <div>
            <div style="font-size:11.5px; font-weight:800; color:#047857; text-transform:uppercase;">Assigned Consultant</div>
            <div style="font-size:15px; font-weight:800; color:#064e3b;">${esc(c.assigned_consultant_name || 'Dr. Mukul')} (@${esc(c.assigned_consultant_username || 'drmukul')})</div>
          </div>
          ${${isDone ? '<span style="background:#15803d; color:#fff; padding:6px 14px; border-radius:99px; font-size:12.5px; font-weight:800;">✓ Session Completed Successfully</span>' : ''}
        </div>

        <div class="student-chat-wrap">
          <div class="student-chat-head">
            <span>💬 Chat with Your Consultant (${esc(c.assigned_consultant_name || 'Consultant')})</span>
            <span style="font-size:11px; opacity:0.8;">${${isDone ? 'Session Locked' : 'Live Updates (4s)'}</span>
          </div>
          <div id="studentChatList" class="student-chat-list"></div>
          ${isDone ? `<div style="background:#dcfce7; color:#166534; padding:12px; text-align:center; font-weight:800; font-size:13px;">✓ Session Completed Successfully — New messages are locked.</div>` : `
              <form id="studentChatForm" class="student-chat-form">
                <input type="text" id="studentChatInput" placeholder="Ask your consultant about universities, documents, or visa..." required autocomplete="off">
                <button type="submit" style="background:#0b7a48; color:#fff; border:none; padding:9px 16px; border-radius:8px; font-weight:700; cursor:pointer;">Send</button>
              </form>
            `}
        </div>
      ` : `
        <div style="background:#fffbeb; border:1px solid #fde68a; border-radius:12px; padding:14px; color:#92400e; font-size:13.5px; font-weight:600;">
          ⏳ Your booking &amp; payment (${inr(c.fee_paid)}) are received. Once Dr. Mukul / Admin approves and assigns your consultant, their name and live chat box will unlock right here.
        </div>
      `}
    </div>
  `;

  if (isApproved) {
    renderStudentChatMessages(messages);
    const chatForm = $('#studentChatForm');
    if (chatForm) {
      chatForm.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const input = $('#studentChatInput');
        const txt = input.value.trim();
        if (!txt) return;
        input.value = '';
        try {
          await api(`/api/consultations/${encodeURIComponent(c.booking_code)}/messages`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: txt, phone: activeTrackPhone })
          });
          await pollStudentChatMessages();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }
  }

  if (startPolling) {
    if (studentChatPollTimer) clearInterval(studentChatPollTimer);
    studentChatPollTimer = setInterval(() => {
      if (activeTrackCode && !$('#consultancyView')?.hidden) {
        pollStudentChatMessages();
      }
    }, 4000);
  }
}

function renderStudentChatMessages(msgs) {
  const listEl = $('#studentChatList');
  if (!listEl) return;
  if (!msgs || !msgs.length) {
    listEl.innerHTML = '<div style="text-align:center; color:#64748b; font-size:13px; margin-top:40px;">No messages yet. Start the conversation with your consultant!</div>';
    return;
  }
  const atBottom = listEl.scrollHeight - listEl.scrollTop <= listEl.clientHeight + 40;
  listEl.innerHTML = msgs.map(m => {
    const isMe = m.sender_role === 'student';
    const time = m.created_at  new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    return `
      <div class="sc-bubble ${${isMe ? 'me' : 'them'}">
        <div style="font-size:10.5px; opacity:0.8; font-weight:700; margin-bottom:2px;">${esc(m.sender_name)} • ${esc(time)}</div>
        <div>${esc(m.message)}</div>
      </div>
    `;
  }).join('');
  if (atBottom) listEl.scrollTop = listEl.scrollHeight;
}

async function pollStudentChatMessages() {
  if (!activeTrackCode) return;
  try {
    const data = await api(`/api/consultations/${encodeURIComponent(activeTrackCode)}/messages?phone=${encodeURIComponent(activeTrackPhone)}`);
    if (data.consultation && data.consultation.status === 'Session Done') {
      clearInterval(studentChatPollTimer);
      renderConsultTrackerCard(data.consultation, data.messages || [], false);
      return;
    }
    renderStudentChatMessages(data.messages || []);
  } catch (e) {}
}

// Initialize Application
(async function init() {
  try {
    updateWishlistBadge();
    updateCustomerAuthUI();

    $('#lang').innerHTML = Object.entries(I18N).map(([k, v]) => `
      <option value="${k}">${v._n}</option>
    `).join('');
    $('#lang').value = lang;

    st.cfg = await api('/api/config');
    $('#logo').textContent = st.cfg.shop || 'Aashvi Hub';
    document.title = `${st.cfg.shop || 'Aashvihub'} — Study | Travel | Explore & Store`;

    if (!st.cfg.online_payment) {
      const onlineLbl = $('#onlineLbl');
      if (onlineLbl) onlineLbl.hidden = true;
    }

    // Default Gateway Landing Experience unless ?mode=store or ?mode=consultancy
    const params = new URLSearchParams(window.location.search);
    const reqMode = params.get('mode');
    if (reqMode === 'store') {
      st.view = 'home';
      setPortalMode('home');
    } else if (reqMode === 'consultancy') {
      st.view = 'consultancy';
      setPortalMode('consultancy');
    } else {
      st.view = 'gateway';
      setPortalMode('gateway');
    }

    st.catalog = await api('/api/catalog');
    st.cat = null;
    st.sub = null;
    renderCats();

    if (localStorage.pin) {
      checkPin(localStorage.pin).catch(() => {});
    }

    applyLang();
    loadTheme().catch(() => {});
    loadHomeProducts();
    loadConsultancyFees().catch(() => {});
  } catch (err) {
    console.error('Initialization error:', err);
  }
})();
