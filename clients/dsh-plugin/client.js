window.__ModuleLoader__.load({
  id: '@paper-agent/dsh-benchmark-preview',
  factory(require) {
    const { createElement } = require('react')
    const panelId = 'paper-benchmark-preview'
    const label = 'Benchmark · 开发预览'

    function PreviewPanel() {
      return createElement('section', { 'aria-label': label },
        createElement('h1', null, label),
        createElement('p', null, '用于验证 DSH 侧栏与主面板挂载。'))
    }

    function PreviewIcon() {
      return createElement('span', { 'aria-hidden': true }, '▥')
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(function* () {
          yield ctx.slots.inject('main', () => ctx.slots.register({
            name: 'main',
            key: panelId,
          }, PreviewPanel))
          yield ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist',
            id: panelId,
            label: () => label,
          }, PreviewIcon))
        })
      },
    }
  },
})
