import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createRouter, createWebHistory } from 'vue-router'
import Antd, { message } from 'ant-design-vue'
import type { GraphData } from '@/types/wiki'

const mockChart = {
  setOption: vi.fn(),
  resize: vi.fn(),
  dispose: vi.fn(),
  on: vi.fn(),
  getZr: vi.fn(() => ({ on: vi.fn() })),
}
vi.mock('echarts/core', () => ({ init: vi.fn(() => mockChart), use: vi.fn() }))
vi.mock('echarts/charts', () => ({ GraphChart: {} }))
vi.mock('echarts/components', () => ({ TooltipComponent: {}, LegendComponent: {} }))
vi.mock('echarts/renderers', () => ({ CanvasRenderer: {} }))

vi.mock('@/api/wiki', () => ({
  getGraph: vi.fn(),
  getEntity: vi.fn(),
  getConcept: vi.fn(),
}))

import { getGraph, getEntity, getConcept } from '@/api/wiki'
import GraphView from './GraphView.vue'
import GraphChart from './components/GraphChart.vue'

const mockedGetGraph = vi.mocked(getGraph)
const mockedGetEntity = vi.mocked(getEntity)
const mockedGetConcept = vi.mocked(getConcept)

const sample: GraphData = {
  nodes: [
    { id: 'e12', name: 'OpenAI', category: 'org', value: 3, symbolSize: 18 },
    { id: 'e45', name: 'GPT-5', category: 'product', value: 2, symbolSize: 16 },
    { id: 'c3', name: '混合专家模型', category: 'technique', value: 1, symbolSize: 14 },
  ],
  links: [{ source: 'e12', target: 'c3', predicate: '采用', value: 0.7 }],
  categories: [{ name: 'org' }, { name: 'product' }, { name: 'technique' }],
  truncated: false,
}

// The filter watcher fires once on mount — readQuery assigns fresh arrays to
// entityTypes/namespaces — and schedules a redundant reload 300ms later (see
// BACKLOG). Anything that counts calls or spies on the router has to let that
// land first, or the result depends on how fast the machine is: this file went
// green locally and red on CI for exactly that reason.
const MOUNT_DEBOUNCE_MS = 300

async function mountAt(path: string) {
  const router = createRouter({
    history: createWebHistory(),
    routes: [
      { path: '/graph', component: GraphView },
      { path: '/wiki/:id', component: { template: '<div>entry</div>' } },
    ],
  })
  router.push(path)
  await router.isReady()
  const wrapper = mount(GraphView, { global: { plugins: [router, Antd] } })
  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, MOUNT_DEBOUNCE_MS + 50))
  await flushPromises()
  return { wrapper, router }
}

/** Stands in for a click on the canvas; ECharts itself is mocked out above. */
function clickNode(wrapper: VueWrapper, id: string, name: string) {
  wrapper.findComponent(GraphChart).vm.$emit('nodeClick', id, name)
  return flushPromises()
}

function lastGraphCall() {
  return mockedGetGraph.mock.calls.at(-1)?.[0]
}

describe('GraphView node clicks', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockedGetGraph.mockResolvedValue(sample)
    mockedGetEntity.mockResolvedValue({ name: 'OpenAI' } as Awaited<ReturnType<typeof getEntity>>)
    mockedGetConcept.mockResolvedValue({
      name: '混合专家模型',
    } as Awaited<ReturnType<typeof getConcept>>)
  })

  it('focuses the graph on a node clicked in the full graph, rather than leaving the page', async () => {
    const { wrapper, router } = await mountAt('/graph')
    mockedGetGraph.mockClear()

    await clickNode(wrapper, 'e12', 'OpenAI')

    expect(router.currentRoute.value.path).toBe('/graph')
    expect(router.currentRoute.value.query.center).toBe('e12')
    expect(lastGraphCall()).toMatchObject({ center: 'e12', depth: 1 })
    expect(wrapper.text()).toContain('以 OpenAI 为中心的关系网络')
  })

  it('names the centre from the clicked node, without a round trip for what it already knows', async () => {
    const { wrapper } = await mountAt('/graph')

    await clickNode(wrapper, 'c3', '混合专家模型')

    expect(wrapper.text()).toContain('以 混合专家模型 为中心的关系网络')
    expect(mockedGetEntity).not.toHaveBeenCalled()
    expect(mockedGetConcept).not.toHaveBeenCalled()
  })

  it('keeps focusing rather than navigating when another node is clicked inside the ego graph', async () => {
    // One rule in both views: a click moves the focus. That is what lets you
    // walk the graph hop by hop instead of the ego view being a dead end.
    const { wrapper, router } = await mountAt('/graph?center=e12')

    await clickNode(wrapper, 'e45', 'GPT-5')

    expect(router.currentRoute.value.path).toBe('/graph')
    expect(router.currentRoute.value.query.center).toBe('e45')
  })

  it('opens the entry when the node that is already the centre is clicked', async () => {
    const { wrapper, router } = await mountAt('/graph?center=e12')

    await clickNode(wrapper, 'e12', 'OpenAI')

    expect(router.currentRoute.value.path).toBe('/wiki/12')
  })

  it('stays put and explains when the centre is a concept, which has no entry page', async () => {
    const { wrapper, router } = await mountAt('/graph?center=c3')
    const info = vi.spyOn(message, 'info')

    await clickNode(wrapper, 'c3', '混合专家模型')

    expect(router.currentRoute.value.path).toBe('/graph')
    expect(router.currentRoute.value.query.center).toBe('c3')
    expect(info).toHaveBeenCalledTimes(1)
  })

  it('offers the entry from the banner too, since the centre moves when the layout re-runs', async () => {
    const { wrapper } = await mountAt('/graph?center=e12')

    expect(wrapper.find('.graph-view__entry-link').attributes('href')).toBe('/wiki/12')
  })

  it('has no banner entry link for a concept centre', async () => {
    const { wrapper } = await mountAt('/graph?center=c3')

    expect(wrapper.find('.graph-view__entry-link').exists()).toBe(false)
  })

  it('pushes history when focusing, so Back returns to the full graph', async () => {
    const { wrapper, router } = await mountAt('/graph')
    const push = vi.spyOn(router, 'push')
    const replace = vi.spyOn(router, 'replace')

    await clickNode(wrapper, 'e12', 'OpenAI')

    // A filter tweak replaces (see writeQuery); focusing is a navigation step,
    // and Back has to land on the full graph rather than skip past it. The
    // route assertion keeps this from passing on a push to the entry page.
    expect(router.currentRoute.value.query.center).toBe('e12')
    expect(push).toHaveBeenCalledTimes(1)
    expect(replace).not.toHaveBeenCalled()
  })

  it('loads the graph once per click, not once for the click and again for the URL it wrote', async () => {
    const { wrapper } = await mountAt('/graph')
    mockedGetGraph.mockClear()

    await clickNode(wrapper, 'e12', 'OpenAI')

    expect(mockedGetGraph).toHaveBeenCalledTimes(1)
  })

  it('still reacts to a centre arriving from outside, such as the entry page link', async () => {
    const { wrapper, router } = await mountAt('/graph')
    mockedGetGraph.mockClear()

    await router.push('/graph?center=e45')
    await flushPromises()

    expect(lastGraphCall()).toMatchObject({ center: 'e45' })
    expect(mockedGetEntity).toHaveBeenCalledWith(45)
    expect(wrapper.text()).toContain('为中心的关系网络')
  })

  it('resolves a concept centre arriving from outside through the concept endpoint', async () => {
    const { wrapper } = await mountAt('/graph?center=c3')

    expect(mockedGetConcept).toHaveBeenCalledWith(3)
    expect(wrapper.text()).toContain('以 混合专家模型 为中心的关系网络')
  })

  it('asks for the whole history by default, matching the API', async () => {
    // A window as the default left the page empty once the daily run had not
    // fed it for longer than the window. See ADR-021.
    await mountAt('/graph')

    expect(lastGraphCall()).toMatchObject({ days: 0 })
  })

  it('keeps a 30-day window in the URL, so a shared link to it still means 30 days', async () => {
    // 30 used to be the default and was therefore left out of the URL; now it
    // is a choice like any other and has to survive the round trip.
    const { router } = await mountAt('/graph?days=30')

    expect(lastGraphCall()).toMatchObject({ days: 30 })
    expect(router.currentRoute.value.query.days).toBe('30')
  })

  it('asks for the default node limit, matching the API', async () => {
    // Hard-coded rather than imported from the component on purpose: this
    // asserts the *number* agreed with graph.py::DEFAULT_LIMIT, and importing
    // the constant would make the test agree with whatever it happens to be.
    await mountAt('/graph')

    expect(lastGraphCall()).toMatchObject({ limit: 50 })
  })

  it('leaves the default limit out of the URL, so a bare /graph link stays clean', async () => {
    // The other half of that agreement (ADR-018): the URL omits `limit` when it
    // matches the default, so a drifted frontend default would silently change
    // what a shared /graph link means.
    const { router } = await mountAt('/graph')

    expect(router.currentRoute.value.query.limit).toBeUndefined()
  })

  it('keeps days=0 meaning all history', async () => {
    // Links shared while 30 was the default spell out `days=0` for the full
    // view; they must keep opening it.
    await mountAt('/graph?days=0')

    expect(lastGraphCall()).toMatchObject({ days: 0 })
  })

  it('hides the vaguest predicate by default, matching the API', async () => {
    await mountAt('/graph')

    expect(lastGraphCall()).toMatchObject({ exclude_predicate: '涉及' })
  })

  it('sends an empty exclusion rather than omitting it, so nothing stays hidden', async () => {
    // Omitting the parameter would hand the decision back to the API default,
    // which is the opposite of what clearing the filter asks for.
    await mountAt('/graph?exclude_predicate=')

    expect(lastGraphCall()).toMatchObject({ exclude_predicate: '' })
  })

  it('reads the hidden predicates back off the URL', async () => {
    await mountAt('/graph?exclude_predicate=涉及,支持')

    expect(lastGraphCall()).toMatchObject({ exclude_predicate: '涉及,支持' })
  })

  it('discovers the predicate options with nothing hidden', async () => {
    // The discovery call has to see 涉及 too, or it could never be un-hidden.
    await mountAt('/graph')

    expect(mockedGetGraph.mock.calls[0][0]).toMatchObject({ exclude_predicate: '' })
  })

  it('tells the canvas what a click will do, which differs between the two views', async () => {
    const { wrapper } = await mountAt('/graph')
    expect(wrapper.findComponent(GraphChart).props('clickHint')).toBe('点击聚焦到该节点')

    const ego = await mountAt('/graph?center=e12')
    expect(ego.wrapper.findComponent(GraphChart).props('clickHint')).toBe(
      '点击聚焦，点中心节点进入词条',
    )
  })
})
