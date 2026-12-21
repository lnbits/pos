import {
  calculateSale,
  decimal,
  digits,
  fail,
  identifier,
  minor,
  percent,
  proportion
} from './domain.js'

export function merchants(host, terminal, checkout, access) {
  const {db} = host
  function call(extensionId, path, method = 'GET', body) {
    const r = host.request({
      extensionId,
      method,
      path,
      body: JSON.stringify(body)
    })
    if (!(r.statusCode >= 200 && r.statusCode < 300))
      fail(
        'Merchant request failed. Check permissions and the target before retrying.'
      )
    const data = JSON.parse(r.body)
    if (!data || data.ok === false || data.error || data.detail)
      fail('Check the merchant response before retrying.')
    return data
  }
  return {
    inventories() {
      return call('stockmanager', '/inventories').map(
        ({id, name, currency}) => ({id, name, currency})
      )
    },
    catalog({id, inventory}) {
      const t = JSON.parse(terminal(id).data_json),
        inv = call('stockmanager', '/inventories').find(
          (i) => i.id === identifier(inventory)
        )
      if (!inv || t.currency !== inv.currency)
        fail('Choose an inventory in the terminal currency.')
      if (
        inv.is_tax_inclusive != null &&
        inv.is_tax_inclusive !== t.tax_inclusive
      )
        fail('Match terminal and inventory tax settings first.')
      const page = call(
        'stockmanager',
        '/items/' + inventory + '/paginated?limit=100'
      )
      if (
        !Array.isArray(page.data) ||
        page.total !== page.data.length ||
        page.total > 100
      )
        fail('Select an inventory with at most 100 products.')
      const products = page.data
        .filter(
          (p) => p.is_active === true && p.is_approved === true && p.price > 0
        )
        .map((p) => {
          if (p.inventory_id !== inventory) fail('Product inventory mismatch.')
          const tags = Array.isArray(p.tags)
            ? p.tags
            : (p.tags || '').split(',')
          const discount = percent(
            p.discount_percentage ?? inv.global_discount_percentage ?? 0,
            'discount'
          )
          const price = proportion(
            minor(p.price, t.currency),
            10000 - discount,
            10000,
            true
          )
          return {
            id: identifier(p.id),
            title: p.name,
            price: decimal(price, t.currency),
            tax: p.tax_rate ?? inv.default_tax_rate ?? null,
            categories: tags
              .map((tag) => tag.trim())
              .filter(Boolean)
              .slice(0, 10),
            disabled: p.quantity_in_stock === 0,
            description: (p.description || '').slice(0, 240)
          }
        })
      if (!products.length) fail('No active products.')
      return {id, inventory, products}
    },
    applyStock({checkout_id}) {
      const c = checkout(checkout_id),
        {sale, stock} = JSON.parse(c.data_json)
      if (c.status !== 'paid' || !stock) fail('Select a paid inventory sale.')
      const counts = new Map()
      for (const row of sale.items)
        if (stock.ids.includes(row.product_id))
          counts.set(
            row.product_id,
            (counts.get(row.product_id) || 0) + row.quantity
          )
      if (!counts.size) fail('No inventory products in this sale.')
      const items = Array.from(counts)
      let updated = 0
      for (let i = 0; i < items.length; i += 25) {
        const batch = items.slice(i, i + 25)
        const result = call(
          'stockmanager',
          '/items/' + identifier(stock.inventory) + '/quantities',
          'PATCH',
          {
            idempotency_key: 'pos_' + c.id + '_' + i,
            source: 'pos',
            ids: batch.map((r) => r[0]),
            quantities: batch.map((r) => r[1])
          }
        )
        // Stock Manager omits untracked and already empty items.
        if (
          !Array.isArray(result) ||
          new Set(result.map((row) => row.id)).size !== result.length ||
          result.some(
            (row) =>
              row.inventory_id !== stock.inventory ||
              !batch.some(([id]) => id === row.id) ||
              !Number.isSafeInteger(row.quantity_in_stock) ||
              row.quantity_in_stock < 0
          )
        )
          fail('Verify stock in Stock Manager.')
        updated += result.length
      }
      return {updated}
    },
    requestTab(input) {
      const {t, settings} = access(input.link, true)
      if (!settings.tabs_enabled) fail('Tabs disabled.')
      const action_id = identifier(input.action_id),
        sale = calculateSale(settings, input)
      const old = db.list('tab_requests', {terminal_id: t.id, action_id}, 1, 0)
        .rows[0]
      if (old) {
        if (t.id !== old.terminal_id || old.sale_json !== JSON.stringify(sale))
          fail('Request mismatch.')
        if (old.status === 'rejected') fail('Request declined.')
        return {id: old.id}
      }
      if (
        db.list('tab_requests', {terminal_id: t.id, status: 'requested'}, 0, 0)
          .total >= 25
      )
        fail('Review pending requests first.')
      const id = host.id('tab')
      db.set('tab_requests', {
        id,
        action_id,
        terminal_id: t.id,
        sale_json: JSON.stringify(sale),
        status: 'requested',
        tab: '',
        created_at: host.now()
      })
      return {id}
    },
    requests({id}) {
      const tid = terminal(id).id
      return ['requested', 'posting']
        .flatMap(
          (status) =>
            db.list('tab_requests', {terminal_id: tid, status}, 25, 0).rows
        )
        .map((row) => ({...row, sale: JSON.parse(row.sale_json)}))
    },
    tabs() {
      return call('opentabs', '/tabs')
        .filter((t) => t.status === 'open' && !t.is_archived)
        .map(({id, name, currency}) => ({id, name, currency}))
    },
    approveTab(input) {
      const row = db.get('tab_requests', identifier(input.id))
      if (!row || !['posting', 'requested'].includes(row.status))
        fail('Request unavailable.')
      if (input.reject === true) {
        if (row.status !== 'requested') fail('Verify this charge in OpenTabs.')
        db.set('tab_requests', {...row, status: 'rejected'})
        return {rejected: true}
      }
      const t = terminal(row.terminal_id)
      if (!t.active || !JSON.parse(t.data_json).tabs_enabled)
        fail('Tabs disabled.')
      const sale = JSON.parse(row.sale_json),
        tab = identifier(input.tab)
      if (row.tab && tab !== row.tab)
        fail('Only the original tab can be retried.')
      const target = call('opentabs', '/tabs/' + tab)
      if (target.id !== tab || target.is_archived || target.status !== 'open')
        fail('Select an open tab.')
      if (
        target.currency !==
          (sale.currency === 'sat' ? 'sats' : sale.currency.toLowerCase()) ||
        digits(sale.currency) > 2
      )
        fail('Tab currency does not match.')
      // Bind even a lost reply to this tab and one idempotency key.
      db.transaction(() => {
        const current = db.get('tab_requests', row.id)
        if (
          !current ||
          !['posting', 'requested'].includes(current.status) ||
          (current.tab && current.tab !== tab)
        )
          fail('Verify the previous charge in OpenTabs.')
        db.set('tab_requests', {...current, status: 'posting', tab})
      })
      row.tab = tab
      const key = 'pos_' + row.id
      const entry = call('opentabs', '/tabs/' + tab + '/entries', 'POST', {
        entry_type: 'charge',
        amount: decimal(sale.total_minor, sale.currency),
        description: 'PoS ' + row.id,
        source: 'pos',
        source_id: row.id,
        idempotency_key: key
      })
      if (
        entry.tab_id !== tab ||
        entry.idempotency_key !== key ||
        entry.source_id !== row.id ||
        entry.source !== 'pos' ||
        entry.entry_type !== 'charge' ||
        minor(entry.amount, sale.currency) !== sale.total_minor
      )
        fail('Verify charge in OpenTabs.')
      row.status = 'posted'
      db.set('tab_requests', row)
      return {posted: true}
    }
  }
}
