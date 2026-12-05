Component({
  data: {
    selected: 0,
    themeClass: 'theme-dark',
    list: [
      { pagePath: '/pages/index/index', text: '半导体 SOX' },
      { pagePath: '/pages/ndx/index', text: '纳指100' },
      { pagePath: '/pages/top10/index', text: '市值前十五' },
      { pagePath: '/pages/ai/index', text: 'AI主线' }
    ]
  },

  lifetimes: {
    attached() {
      const theme = wx.getStorageSync('zero-point-wave-theme');
      this.setData({ themeClass: theme === 'light' ? 'theme-light' : 'theme-dark' });
    }
  },

  methods: {
    switchTab(event) {
      const index = Number(event.currentTarget.dataset.index);
      const item = this.data.list[index];
      if (!item || index === this.data.selected) return;
      this.setData({ selected: index });
      wx.switchTab({ url: item.pagePath });
    }
  }
});
