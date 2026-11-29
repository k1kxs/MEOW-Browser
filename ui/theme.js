try {
  const preference = localStorage.getItem('orbit-theme') || 'light';
  document.documentElement.dataset.theme = preference === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light' : preference;
} catch { document.documentElement.dataset.theme = 'light'; }
