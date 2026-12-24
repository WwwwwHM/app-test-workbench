// 设备预设：屏幕尺寸为 CSS 像素（含模拟状态栏），iframe 视口 = 宽 × (高 - statusHeight)。
// zoom 为切换设备时的默认缩放（桌面 Web 预设缩到 0.6 才能放进中间舞台）。
export const DEVICES = [
  { id: 'android-390', name: 'Android · 390×844', width: 390, height: 844, dpr: 3, os: 'android', notch: 'punch', statusHeight: 28 },
  { id: 'android-small', name: '小屏 Android · 360×800', width: 360, height: 800, dpr: 3, os: 'android', notch: 'punch', statusHeight: 26 },
  { id: 'android-large', name: '大屏 Android · 412×915', width: 412, height: 915, dpr: 2.6, os: 'android', notch: 'punch', statusHeight: 28 },
  { id: 'iphone-14', name: 'iPhone 14 · 390×844', width: 390, height: 844, dpr: 3, os: 'ios', notch: 'island', statusHeight: 38 },
  { id: 'iphone-se', name: 'iPhone SE · 375×667', width: 375, height: 667, dpr: 2, os: 'ios', notch: 'none', statusHeight: 20 },
  { id: 'web-desktop', name: '桌面 Web · 1280×800（PC 页面用）', width: 1280, height: 800, dpr: 1, os: 'web', notch: 'none', statusHeight: 0, zoom: 0.6 }
]

export function findDevice(id) {
  return DEVICES.find(item => item.id === id) || DEVICES[0]
}
