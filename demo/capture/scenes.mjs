// What the stand-in agents say and do in the demo projects. Invented work on invented code.
const read = (file, lines) => ({ k: 'read', file, lines, ms: 520 })
const run = (cmd, out, ms = 1100) => ({ k: 'run', cmd, out, ms })
const say = (text) => ({ k: 'say', text })
const you = (text) => ({ k: 'you', text })
const wait = (ms, label) => ({ k: 'wait', ms, label })
const edit = (file, diff, more = {}) => ({ k: 'edit', file, diff, ms: 900, ...more })
const ok = '\x1b[32m✓\x1b[39m', done = (s) => ({ k: 'done', s })

const CART = edit('lib/cart.ts', [[' ', 4, 'export type Item = { price: number; qty: number }'], ['-', 5, 'export const total = () => 0'], ['+', 5, 'export const total = (items: Item[]) =>'], ['+', 6, '  items.reduce((sum, i) => sum + i.price * i.qty, 0)']])
const SUMMARY = edit('app/checkout/summary.tsx', [['+', 1, 'export function Summary({ items }: Cart) {'], ['+', 2, '  return ('], ['+', 3, '    <section aria-label="Order summary">'], ['+', 4, '      {items.map((i) => <Row key={i.id} {...i} />)}'], ['+', 5, '      <Total value={total(items)} />']], { add: true })
const DELIVERY = edit('app/checkout/delivery.tsx', [['+', 1, 'export const OPTIONS = ['], ['+', 2, '  { id: "standard", label: "Standard", price: 0 },'], ['+', 3, '  { id: "express", label: "Express", price: 6 },'], ['+', 4, ']']], { add: true })
const TESTS = [
  wait(700), read('app/checkout/page.tsx'), read('lib/cart.ts'),
  say('The total and the postcode check carry the risk, so I’ll cover those first.'),
  edit('test/checkout.test.tsx', [['+', 1, 'test("adds up every item", () => {'], ['+', 2, '  expect(total(cart)).toBe(84)'], ['+', 3, '})'], ['+', 4, 'test("asks for a postcode", async () => {'], ['+', 5, '  await user.click(pay)'], ['+', 6, '  expect(postcode).toBeInvalid()'], ['+', 7, '})']], { add: true }),
  run('npm test -- checkout', [`${ok} adds up every item`, `${ok} asks for a postcode`, `${ok} updates the total with delivery`, '', 'Tests  3 passed (3)'], 1800),
  say('Three tests cover the checkout, and all pass. They check the total, the postcode and the delivery price.')
]

export const SCENES = {
  // lantern-shop
  'shop-claude': {
    title: 'Checkout', usage: { five: 42, week: 18, context: 31 },
    seed: [you('Build the checkout page: address, delivery and an order summary.'), say('I’ll start with the cart total, then build the page around it.'), read('lib/cart.ts', 22), CART, SUMMARY, run('npm run typecheck', ['No errors']),
      say('The checkout page is ready.\n- The summary updates as the cart changes\n- The total is worked out in one place, `lib/cart.ts`\n- Every field has a label and works from the keyboard'), done(48)],
    on: [
      [/deliver/i, [wait(900), say('I’ll add the two options and include the price in the total.'), DELIVERY, { k: 'page', v: 2 }, wait(500), run('npm run typecheck', ['No errors'], 800), say('Delivery is on the page: Standard is free, Express is £6. The total follows your choice.')], 'Building'],
      [/review|read/i, [wait(800), read('test/checkout.test.tsx'), say('The tests cover what I’d check by hand. I’d add one for an empty cart.')], 'Reading']
    ]
  },
  'shop-codex': { title: 'Form tests', usage: { five: 23, week: 9 }, seed: [you('Read the cart code and tell me what is untested.'), read('lib/cart.ts'), say('`total` has no tests, and nothing checks the checkout form. I can write both when the page settles.'), done(12)], on: [[/./, TESTS, 'Working', 'Form tests']] },
  'shop-codex-busy': { title: 'Form tests', usage: { five: 23, week: 9 }, seed: [you('Write tests for the checkout form.')], play: [...TESTS.slice(0, 5), wait(60_000)] },
  'shop-opencode': { title: 'Accessibility pass', seed: [you('Check the checkout page for accessibility.'), read('app/checkout/page.tsx'), run('npx axe http://localhost:3000/checkout', ['0 violations found']), say('The page passes. One suggestion: move focus to the first invalid field when someone presses Pay.'), done(21)], on: [] },
  // tide-api
  'api-claude': { title: 'Rate limits', usage: { five: 42, week: 18, context: 12 }, label: 'Testing', seed: [you('Limit each key to 60 requests a minute.'), read('src/index.ts'), edit('src/limits.ts', [['+', 1, 'export const perMinute = 60'], ['+', 2, 'export const limiter = slidingWindow({ max: perMinute })']], { add: true })], play: [wait(3000), run('npm test -- limits', [`${ok} lets 60 requests through`, `${ok} answers 429 on the 61st`], 2500), wait(120_000, 'Checking the headers')] },
  'api-opencode': { title: 'Webhook review', seed: [you('Review the webhook handler for retries.'), read('src/webhooks.ts'), say('Retries are safe: each event id is stored before it’s handled, so a repeat is ignored.'), done(17)], on: [] },
  // field-notes
  'notes-claude': { title: 'Offline sync', usage: { five: 42, week: 18, context: 45 }, seed: [you('Save notes while offline and send them when the connection is back.'), edit('src/sync/queue.ts', [['+', 1, 'export async function flush() {'], ['+', 2, '  for (const note of await pending()) await send(note)'], ['+', 3, '}']]), run('npm test -- sync', [`${ok} keeps notes written offline`, `${ok} sends them in order`]), say('Offline notes now queue on the phone and send in order. Both tests pass, so I’d like to push the branch.')],
    ask: { k: 'menu', cmd: 'git push origin offline-sync', why: 'Push the branch to the remote', name: 'git push' }, then: [run('git push origin offline-sync', ['offline-sync -> offline-sync'], 900), say('Pushed `offline-sync`. It’s ready for review.')] },
  // atlas-docs
  'docs-gemini': { title: 'Search page', seed: [you('Make the search page work without JavaScript.'), read('src/pages/search.astro'), edit('src/pages/search.astro', [['+', 8, '<form action="/search" role="search">'], ['+', 9, '  <input name="q" type="search" required />']]), say('Search is now a plain form that the server answers. JavaScript only adds results as you type.'), done(26)], on: [] },
  // paper-kite, for a usage limit
  'kite-claude': { title: 'Wind physics', usage: { five: 86, week: 41, context: 38 }, seed: [you('Make the kite drift with gusts instead of sliding.'), read('src/wind.ts'), edit('src/wind.ts', [['-', 12, 'kite.x += wind'], ['+', 12, 'kite.vx += (gust(t) - kite.vx) * drag'], ['+', 13, 'kite.x += kite.vx * dt']]), say('The kite now leans into each gust. Next I’ll tune the string so it pulls back.'), done(34)],
    on: [[/./, [wait(1200), read('src/string.ts'), wait(900), { k: 'usage', five: 100, week: 43, context: 40 }, wait(900), { k: 'stop', text: 'You’ve hit your limit · resets 6pm' }], 'Tuning']] },
  // A new line in any project
  'claude-new': { usage: { five: 42, week: 18, context: 4 }, on: [[/./, [wait(900), read('README.md'), say('I’ve read the project. Here’s where I’d start.'), wait(60_000)], 'Reading']] },
  'codex-new': { usage: { five: 23, week: 9 }, on: [[/first request/i, [wait(700), read('src/index.ts'), say('The database connects on the first request. I’ll open it when the server starts.'), edit('src/index.ts', [['+', 4, 'await db.connect()'], ['+', 5, 'serve({ fetch: app.fetch })']]), wait(60_000)], 'Working', 'Slow first request'], [/limit|brief|hand|pick/i, [wait(900), read('src/wind.ts'), say('Picking up from @claude: gusts work, and the string still needs tuning.'), edit('src/string.ts', [['+', 5, 'const stretch = length(line) - rest'], ['+', 6, 'kite.vy -= stretch * tension * dt']]), run('npm test -- string', [`${ok} pulls back when stretched`]), say('The string now pulls the kite back as it stretches. The test passes.')], 'Working', 'Wind physics'], [/./, TESTS, 'Working', 'Form tests']] },
  'opencode-new': { on: [] },
  'gemini-new': { on: [[/./, [wait(900), read('src/wind.ts'), say('Picking up from @claude. The gusts are done; the string still needs tuning.'), edit('src/string.ts', [['+', 5, 'const stretch = length(line) - rest'], ['+', 6, 'kite.vy -= stretch * tension * dt']]), run('npm test -- string', [`${ok} pulls back when stretched`]), say('The string now pulls the kite back as it stretches, and the test passes.')], 'Working', 'Wind physics']] }
}
// The same line once its dev server is up, for the browser panel.
SCENES['shop-claude-dev'] = { ...SCENES['shop-claude'], seed: [...SCENES['shop-claude'].seed.slice(0, -1), say('It’s running at http://localhost:3000/checkout'), done(48)] }
