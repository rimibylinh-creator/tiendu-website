// Supabase client + render helpers — ototiendu.com
const SUPABASE_URL  = 'https://kdqjhlpvxrpijeoibgki.supabase.co'
const SUPABASE_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImtkcWpobHB2eHJwaWplb2liZ2tpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODI1Mjc0NDYsImV4cCI6MjA5ODEwMzQ0Nn0.cm4yaxaZZi6zIbEij8MEZqfHj_EbVhwlOK93szN-rMQ'

const { createClient } = supabase
const db = createClient(SUPABASE_URL, SUPABASE_ANON)

// ── Nguyên lý 3: Cache (SessionStorage, TTL tính bằng giây) ───
const TienduCache = {
  set(key, data, ttl = 300) {
    try {
      sessionStorage.setItem('td_' + key, JSON.stringify({ data, exp: Date.now() + ttl * 1000 }))
    } catch(e) {}
  },
  get(key) {
    try {
      const raw = sessionStorage.getItem('td_' + key)
      if (!raw) return null
      const { data, exp } = JSON.parse(raw)
      if (Date.now() > exp) { sessionStorage.removeItem('td_' + key); return null }
      return data
    } catch(e) { return null }
  }
}

// Nguyên lý 4: Chuẩn hóa tiếng Việt phía client (khớp với hàm SQL)
function normalizeVietnamese(str) {
  return (str || '').toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')  // xóa dấu thanh và dấu phụ
    .replace(/đ/g, 'd').replace(/Đ/g, 'd')
}

// ── Lookup maps cho brand/category (lazy-load, cache trong memory) ──
let _brandsMap = null     // { "Toyota": "uuid-..." }
let _catsMap   = null     // { "phanh": "uuid-..." }

async function getBrandsMap() {
  if (_brandsMap) return _brandsMap
  const { data } = await db.from('brands').select('id, name')
  _brandsMap = {}
  ;(data || []).forEach(b => { _brandsMap[b.name] = b.id })
  return _brandsMap
}

async function getCatsMap() {
  if (_catsMap) return _catsMap
  const { data } = await db.from('categories').select('id, slug')
  _catsMap = {}
  ;(data || []).forEach(c => { _catsMap[c.slug] = c.id })
  return _catsMap
}

// ── Nguyên lý 2: Phân trang — chỉ load PAGE_SIZE sản phẩm mỗi lần ──
const PAGE_SIZE = 24

async function getProductsPaged({ page = 0, categorySlug = '', brandName = '', orKeywords = [], search = '', year = '' } = {}) {
  const from = page * PAGE_SIZE
  const to   = from + PAGE_SIZE - 1

  // Dựng truy vấn; withYear=false để thử lại khi không có kết quả đúng năm
  async function run(withYear) {
    let q = db
      .from('products')
      .select('id, slug, name, price, stock_status, short_specs, thumbnail_url, brands(name, slug), categories(name, slug)', { count: 'exact' })
      .eq('is_published', true)
      .order('created_at', { ascending: false })
      .range(from, to)      // ← Phân trang: chỉ lấy dòng [from, to]

    // Lọc danh mục (tra bảng categories lấy UUID, rồi filter theo category_id)
    if (categorySlug && categorySlug !== 'all') {
      const catMap = await getCatsMap()
      const catId  = catMap[categorySlug]
      if (catId) q = q.eq('category_id', catId)
    }

    // Lọc theo danh sách dòng xe của 1 hãng (khớp tên bất kỳ dòng nào — vì
    // brand_id chưa được gán cho phần lớn dữ liệu tồn kho thực tế)
    if (orKeywords && orKeywords.length) {
      const ors = orKeywords.map(k => `search_text.ilike.%${normalizeVietnamese(k)}%`).join(',')
      q = q.or(ors)
    } else if (brandName) {
      const brandMap = await getBrandsMap()
      const brandId  = brandMap[brandName]
      if (brandId) q = q.eq('brand_id', brandId)
    }

    // Tìm kiếm không dấu trên cột search_text (tên + SKU/mã phụ tùng + xe tương thích + thông số) —
    // mỗi từ khoá là 1 điều kiện ilike riêng (AND), khớp cả khi các từ không liền nhau
    const words = (search || '').trim() ? normalizeVietnamese(search).split(/\s+/).filter(Boolean) : []
    if (withYear && year) words.push(String(year))
    words.forEach(token => { q = q.ilike('search_text', '%' + token + '%') })

    return q
  }

  let { data, error, count } = await run(true)
  let relaxed = false
  // Chọn năm xe mà không có kết quả → thử lại không kèm năm (tên sản phẩm thường ghi dạng "06-16", không phải "2016")
  if (!error && year && (count || 0) === 0) {
    const again = await run(false)
    if (!again.error && (again.count || 0) > 0) { data = again.data; count = again.count; relaxed = true }
  }
  if (error) { console.error('getProductsPaged:', error); return { data: [], count: 0, relaxed: false } }
  return { data: data || [], count: count || 0, relaxed }
}

// ── Fetch ──────────────────────────────────────────────────────

async function getProductBySlug(slug) {
  const { data, error } = await db
    .from('products')
    .select('*, brands(name, slug), categories(name, slug), product_images(image_url, display_order)')
    .eq('slug', slug)
    .eq('is_published', true)
    .single()
  if (error) { console.error('getProductBySlug:', error); return null; }
  return data
}

async function getRelatedProducts(categoryId, excludeSlug, limit = 4) {
  let q = db
    .from('products')
    .select('id, slug, name, price, stock_status, short_specs, thumbnail_url, brands(name, slug), categories(name, slug)')
    .eq('is_published', true)
    .neq('slug', excludeSlug)
    .limit(limit)
  if (categoryId) q = q.eq('category_id', categoryId)
  else q = q.eq('is_featured', true)
  const { data, error } = await q
  if (error) { console.error('getRelatedProducts:', error); return []; }
  return data || []
}

async function getProducts({ limit } = {}) {
  let q = db
    .from('products')
    .select('id, slug, name, price, stock_status, short_specs, thumbnail_url, brands(name, slug), categories(name, slug)')
    .eq('is_published', true)
    .order('created_at', { ascending: false })
  if (limit) q = q.limit(limit)
  const { data, error } = await q
  if (error) console.error('getProducts:', error)
  return data || []
}

async function getFeaturedProducts() {
  // Nguyên lý 3: Dùng cache 5 phút — load lại trang không gọi API
  const cached = TienduCache.get('featured')
  if (cached) return cached

  const { data, error } = await db
    .from('products')
    .select('id, slug, name, price, stock_status, short_specs, thumbnail_url, brands(name, slug), categories(name, slug)')
    .eq('is_published', true)
    .eq('is_featured', true)
    .order('created_at', { ascending: false })
  if (error) console.error('getFeaturedProducts:', error)
  const result = data || []
  TienduCache.set('featured', result, 60)    // cache 60s — thay đổi 'Nổi bật' trong admin hiện nhanh
  return result
}

async function getPosts({ limit } = {}) {
  let q = db
    .from('posts')
    .select('slug, title, excerpt, cover_image_url, published_at, post_categories(name, slug)')
    .eq('is_published', true)
    .order('published_at', { ascending: false })
  if (limit) q = q.limit(limit)
  const { data, error } = await q
  if (error) console.error('getPosts:', error)
  return data || []
}

// Video "Tin vắn từ Tiên Du": số nhỏ hiện trước, bằng nhau thì mới nhất lên trước.
// Bảng chưa tạo (chưa chạy migration_videos.sql) → trả [] để section tự ẩn.
async function getVideos({ limit } = {}) {
  const cached = TienduCache.get('videos')
  if (cached && !limit) return cached
  let q = db
    .from('videos')
    .select('id, slug, title, description, transcript, source, video_url, thumbnail_url, duration_seconds, published_at, updated_at')
    .eq('is_published', true)
    .order('sort_order', { ascending: true })
    .order('published_at', { ascending: false })
  if (limit) q = q.limit(limit)
  const { data, error } = await q
  if (error) { console.warn('getVideos:', error.message); return [] }
  if (!limit) TienduCache.set('videos', data || [], 60)
  return data || []
}

async function getPostBySlug(slug) {
  const { data, error } = await db
    .from('posts')
    .select('*, post_categories(name, slug)')
    .eq('slug', slug)
    .eq('is_published', true)
    .single()
  if (error) console.error('getPostBySlug:', error)
  return data || null
}

async function getProductsBySlugs(slugs) {
  if (!slugs || !slugs.length) return []
  const { data, error } = await db
    .from('products')
    .select('name, slug, price, thumbnail_url, short_specs, brands(name), categories(name), stock_status')
    .in('slug', slugs)
    .eq('is_published', true)
  if (error) console.error('getProductsBySlugs:', error)
  return data || []
}

// ── Helpers ────────────────────────────────────────────────────

function formatPrice(price) {
  return new Intl.NumberFormat('vi-VN').format(price) + ' ₫'
}

function formatDate(iso) {
  const d = new Date(iso)
  return d.getDate() + ' tháng ' + (d.getMonth() + 1) + ', ' + d.getFullYear()
}

function stockClass(status) {
  if (status === 'out_of_stock') return ' stock-out'
  if (status === 'preorder')     return ' stock-preorder'
  return ''
}

function escAttr(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}

function stockLabel(status) {
  if (status === 'out_of_stock') return 'Hết hàng'
  if (status === 'preorder')     return 'Đặt trước'
  return 'Còn hàng'
}

// ── Render ─────────────────────────────────────────────────────

function renderProductCard(p, baseHref) {
  const brand    = p.brands?.name    || ''
  const catName  = p.categories?.name || ''
  const catSlug  = p.categories?.slug || ''
  const specs    = (p.short_specs || []).slice(0, 2)
  const specHTML = specs.map(s =>
    `<div class="product-desc-line"><span class="dot">·</span><span>${s}</span></div>`
  ).join('')
  const href = 'san-pham-chi-tiet.html?slug=' + p.slug
  const brandChip = brand ? `<span class="chip chip-brand">${escAttr(brand.toUpperCase())}</span>` : ''
  const catChip   = catName ? `<span class="chip chip-category">${escAttr(catName)}</span>` : ''
  const hasTags   = brandChip || catChip
  return `
<article class="product-card" data-category="${catSlug}">
  <div class="product-card-image">
    <img src="${escAttr(p.thumbnail_url || '/assets/no-image.svg')}" alt="${escAttr(p.name)}" loading="lazy" onerror="this.src='/assets/no-image.svg'">
    ${hasTags ? `<div class="product-tags"><div class="tag-group">${brandChip}</div>${catChip}</div>` : ''}
  </div>
  <div class="product-card-content">
    <p class="product-name">${escAttr(p.name)}</p>
    <div class="product-desc">${specHTML}</div>
    <div class="product-divider"></div>
    <div class="price-row">
      <span class="price">${formatPrice(p.price)}</span>
      <span class="stock-badge${stockClass(p.stock_status)}">${stockLabel(p.stock_status)}</span>
    </div>
    <a href="${href}" class="btn btn-yellow product-cta">Xem chi tiết →</a>
  </div>
</article>`
}

function renderBlogCard(p, baseHref) {
  const catName  = p.post_categories?.name || ''
  const catSlug  = p.post_categories?.slug || ''
  const href     = 'tin-tuc-chi-tiet.html?slug=' + p.slug
  const coverSrc = p.cover_image_url || 'assets/no-image.svg'
  return `
<article class="blog-card" data-blog-cat="${catSlug}">
  <div class="blog-card-img">
    <img src="${coverSrc}" alt="${p.title}" loading="lazy" onerror="this.src='assets/no-image.svg'">
  </div>
  <div class="blog-card-body">
    <div class="blog-meta">
      <span class="blog-cat-chip">${catName}</span>
      <span class="blog-date">${formatDate(p.published_at)}</span>
    </div>
    <h3 class="blog-card-title">
      <a href="${href}">${p.title}</a>
    </h3>
    <p class="blog-card-excerpt">${p.excerpt || ''}</p>
    <a href="${href}" class="blog-read-more" style="font-size:13px">Đọc tiếp →</a>
  </div>
</article>`
}

function renderFeaturedBlog(p) {
  const catName  = p.post_categories?.name || ''
  const catSlug  = p.post_categories?.slug || ''
  const coverSrc = p.cover_image_url || 'assets/no-image.svg'
  return `
<div class="blog-featured" data-blog-cat="${catSlug}">
  <div class="blog-featured-image">
    <img src="${coverSrc}" alt="${p.title}" onerror="this.src='assets/no-image.svg'">
  </div>
  <div class="blog-featured-content">
    <div class="blog-meta">
      <span class="blog-cat-chip">${catName}</span>
      <span class="blog-date">${formatDate(p.published_at)}</span>
    </div>
    <h2 class="blog-title" style="font-size:30px">
      <a href="tin-tuc-chi-tiet.html?slug=${p.slug}">${p.title}</a>
    </h2>
    <p class="blog-excerpt">${p.excerpt || ''}</p>
    <a href="tin-tuc-chi-tiet.html?slug=${p.slug}" class="blog-read-more">Đọc tiếp →</a>
  </div>
</div>`
}

// ── Re-init tabs sau khi render động ──────────────────────────

function reinitProductTabs(gridId) {
  const grid = document.getElementById(gridId || 'productGrid')
  if (!grid) return
  const tabs = document.querySelectorAll('.tab-btn[data-filter]')

  function applyFilter(filter) {
    grid.querySelectorAll('.product-card').forEach(card => {
      card.style.display = (filter === 'all' || card.dataset.category === filter) ? '' : 'none'
    })
  }

  tabs.forEach(tab => {
    // clone để xoá event listener cũ của main.js nếu có
    const fresh = tab.cloneNode(true)
    tab.parentNode.replaceChild(fresh, tab)
    fresh.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn[data-filter]').forEach(t => t.classList.remove('active'))
      fresh.classList.add('active')
      applyFilter(fresh.dataset.filter)
    })
  })

  // click card → link
  grid.querySelectorAll('.product-card').forEach(card => {
    const link = card.querySelector('.product-cta')
    if (!link) return
    card.addEventListener('click', e => {
      if (!e.target.closest('a, button')) window.location.href = link.href
    })
  })
}

function reinitBlogFilters() {
  const tabs      = document.querySelectorAll('.tab-btn[data-blog-filter]')
  const featWrap  = document.getElementById('blogFeatured')
  const grid      = document.getElementById('blogGrid')
  if (!tabs.length) return

  function applyFilter(filter) {
    if (featWrap) {
      const blogCat = featWrap.querySelector('[data-blog-cat]')?.dataset.blogCat
      featWrap.style.display = (filter === 'all' || blogCat === filter) ? '' : 'none'
    }
    if (grid) {
      grid.querySelectorAll('.blog-card').forEach(card => {
        card.style.display = (filter === 'all' || card.dataset.blogCat === filter) ? '' : 'none'
      })
    }
  }

  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      tabs.forEach(t => t.classList.remove('active'))
      tab.classList.add('active')
      applyFilter(tab.dataset.blogFilter)
    })
  })
}
