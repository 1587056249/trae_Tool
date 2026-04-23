import { el } from '../shared/dom'

export type UiRefs = {
  layout: HTMLDivElement
  browserArea: HTMLElement
  dirPane: HTMLElement
  filePane: HTMLElement
  browserSplitter: HTMLDivElement
  viewerArea: HTMLElement
  mainSplitter: HTMLDivElement
  controlsBar: HTMLElement

  pickBtn: HTMLButtonElement
  recentFoldersSelect: HTMLSelectElement
  rootLabel: HTMLDivElement
  searchInput: HTMLInputElement
  viewFbxBtn: HTMLButtonElement
  viewThumbBtn: HTMLButtonElement
  tagFilterRow: HTMLDivElement

  dirTree: HTMLDivElement

  fileListTitle: HTMLDivElement
  fileList: HTMLDivElement
  fileModelOnlyBtn: HTMLButtonElement
  fileAnimOnlyBtn: HTMLButtonElement

  tagInput: HTMLInputElement
  tagAddBtn: HTMLButtonElement
  tagPills: HTMLDivElement

  takeFilterSelect: HTMLSelectElement
  takeList: HTMLDivElement
  takeDock: HTMLElement
  viewerShell: HTMLDivElement
  viewerCanvas: HTMLDivElement

  viewport: HTMLDivElement
  overlayTop: HTMLDivElement
  overlayFile: HTMLDivElement
  overlayStatus: HTMLDivElement
  overlayMeta: HTMLDivElement
  topControls: HTMLDivElement

  thumbPreview: HTMLDivElement
  thumbPreviewImg: HTMLImageElement
  thumbPreviewTitle: HTMLDivElement
  thumbPreviewSub: HTMLDivElement
  thumbRolePills: HTMLDivElement
  thumbLocateBtn: HTMLButtonElement
  thumbSameRoleBtn: HTMLButtonElement
  thumbSimilarBtn: HTMLButtonElement
  thumbClearSimilarBtn: HTMLButtonElement
  thumbDeleteBtn: HTMLButtonElement

  playBtn: HTMLButtonElement
  renderModeBtn: HTMLButtonElement
  clayBtn: HTMLButtonElement
  shotBtn: HTMLButtonElement
  alwaysTopBtn: HTMLButtonElement
  viewerFullBtn: HTMLButtonElement
  scaleBtn: HTMLButtonElement
  speedBtn: HTMLButtonElement
  fpsSelect: HTMLSelectElement
  upAxisSelect: HTMLSelectElement
  fwdAxisSelect: HTMLSelectElement
  axisResetBtn: HTMLButtonElement
  axisBtn: HTMLButtonElement
  axisPopover: HTMLDivElement
  layoutResetBtn: HTMLButtonElement
  stepBackBtn: HTMLButtonElement
  stepFwdBtn: HTMLButtonElement
  clipSelect: HTMLSelectElement
  timeline: HTMLInputElement
  frameLabel: HTMLDivElement
  frameHud: HTMLDivElement
}

export function createUi(app: HTMLElement): UiRefs {
  const layout = el('div', 'layout')
  const browserArea = el('section', 'browserArea')
  const dirPane = el('aside', 'dirPane')
  const filePane = el('aside', 'filePane')
  const browserSplitter = el('div', 'splitter v')
  const viewerArea = el('main', 'viewerArea')
  const mainSplitter = el('div', 'splitter v')
  const controlsBar = el('footer', 'controlsBar')

  const sidebarHeader = el('div', 'sidebarHeader')
  const pickBtn = el('button', 'chip iconOnly pickFolderBtn', '') as HTMLButtonElement
  pickBtn.title = '选择文件夹'
  const recentFoldersSelect = el('select', 'clipSelect') as HTMLSelectElement
  recentFoldersSelect.innerHTML = '<option value="">最近打开...</option>'
  const rootLabel = el('div', 'rootLabel', '未选择文件夹') as HTMLDivElement
  const searchInput = el('input', 'search') as HTMLInputElement
  searchInput.placeholder = '搜索文件名/路径'
  const viewRow = el('div', 'viewRow')
  const viewFbxBtn = el('button', 'chip active', 'FBX') as HTMLButtonElement
  const viewThumbBtn = el('button', 'chip', '图集') as HTMLButtonElement
  const viewSeg = el('div', 'segmented') as HTMLDivElement
  viewSeg.append(viewFbxBtn, viewThumbBtn)
  viewRow.append(viewSeg)
  const filterTitle = el('div', 'filterTitle', '筛选器')
  const tagFilterRow = el('div', 'tagFilterRow') as HTMLDivElement

  const dirTreeWrap = el('div', 'dirTreeWrap')
  const dirTreeTitle = el('div', 'panelTitle dirTitle panelTitleRow') as HTMLDivElement
  const dirTreeTitleText = el('div', 'panelTitleText', '文件夹')
  const dirTitleActions = el('div', 'viewRow')
  dirTitleActions.append(pickBtn)
  dirTreeTitle.append(dirTreeTitleText, dirTitleActions)
  const dirTree = el('div', 'dirTree') as HTMLDivElement
  dirTreeWrap.append(dirTreeTitle, dirTree)

  const fileListWrap = el('div', 'fileListWrap')
  const fileListTitle = el('div', 'panelTitle fbxTitle panelTitleRow') as HTMLDivElement
  const fileListTitleText = el('div', 'panelTitleText', 'FBX 文件')
  const fileModelOnlyBtn = el('button', 'chip', '模型') as HTMLButtonElement
  const fileAnimOnlyBtn = el('button', 'chip', '动画') as HTMLButtonElement
  const titleActions = el('div', 'viewRow')
  fileModelOnlyBtn.title = '只看无动画的模型 FBX（需要先构建动作特征索引）'
  fileAnimOnlyBtn.title = '只看含动画的 FBX（需要先构建动作特征索引）'
  const fbxKindSeg = el('div', 'segmented') as HTMLDivElement
  fbxKindSeg.append(fileModelOnlyBtn, fileAnimOnlyBtn)
  titleActions.append(fbxKindSeg, viewRow)
  fileListTitle.append(fileListTitleText, titleActions)
  const fileList = el('div', 'fileList') as HTMLDivElement
  fileListWrap.append(fileListTitle, fileList)

  const tagEditor = el('div', 'tagEditor')
  const tagEditorTitle = el('div', 'panelTitle tagTitle', '标签')
  const tagEditorRow = el('div', 'tagEditorRow')
  const tagInput = el('input', 'tagInput') as HTMLInputElement
  tagInput.placeholder = '给当前文件添加标签（回车）'
  const tagAddBtn = el('button', 'btn primary tagAddBtn', '添加') as HTMLButtonElement
  tagAddBtn.title = '添加标签'
  const tagPills = el('div', 'tagPills') as HTMLDivElement
  tagEditorRow.append(tagInput, tagAddBtn)
  tagEditor.append(tagEditorTitle, tagEditorRow, tagPills)

  const takeListWrap = el('div', 'takeListWrap')
  const takeListTitle = el('div', 'panelTitle takeTitle', '动画 Take')
  const takeFilterRow = el('div', 'takeFilterRow')
  const takeFilterSelect = el('select', 'takeFilterSelect') as HTMLSelectElement
  takeFilterSelect.innerHTML =
    '<option value="all">全部</option>' +
    '<option value="locomotion">locomotion</option>' +
    '<option value="combat">combat</option>' +
    '<option value="hit">hit</option>' +
    '<option value="idle">idle</option>'
  takeFilterRow.append(takeFilterSelect)
  const takeList = el('div', 'takeList') as HTMLDivElement
  takeListWrap.append(takeListTitle, takeFilterRow, takeList)

  sidebarHeader.append(recentFoldersSelect, rootLabel, filterTitle, searchInput, tagFilterRow)
  dirPane.append(dirTreeWrap)
  filePane.append(sidebarHeader, fileListWrap, tagEditor)
  browserArea.append(dirPane, browserSplitter, filePane)

  const viewerShell = el('div', 'viewerShell') as HTMLDivElement
  const viewerCanvas = el('div', 'viewerCanvas') as HTMLDivElement
  const takeDock = el('aside', 'takeDock')
  const viewport = el('div', 'viewport') as HTMLDivElement
  const overlayTop = el('div', 'overlayTop') as HTMLDivElement
  const overlayLeft = el('div', 'overlayLeft')
  const overlayFile = el('div', 'overlayFile', '') as HTMLDivElement
  const overlayStatus = el('div', 'overlayStatus', '') as HTMLDivElement
  const overlayMeta = el('div', 'overlayMeta', '未加载模型') as HTMLDivElement
  overlayLeft.append(overlayFile, overlayStatus, overlayMeta)
  const topControls = el('div', 'topControls') as HTMLDivElement
  overlayTop.append(overlayLeft, topControls)
  viewerCanvas.append(viewport, overlayTop)
  takeDock.append(takeListWrap)
  viewerShell.append(viewerCanvas, takeDock)
  viewerArea.append(viewerShell)

  const thumbPreview = el('div', 'thumbPreview') as HTMLDivElement
  const thumbPreviewImg = document.createElement('img')
  thumbPreviewImg.className = 'thumbPreviewImg'
  thumbPreviewImg.decoding = 'async'
  thumbPreviewImg.loading = 'lazy'
  const thumbPreviewMeta = el('div', 'thumbPreviewMeta')
  const thumbPreviewTitle = el('div', 'thumbPreviewTitle', '') as HTMLDivElement
  const thumbPreviewSub = el('div', 'thumbPreviewSub', '') as HTMLDivElement
  const thumbRolePills = el('div', 'thumbRolePills') as HTMLDivElement
  const thumbPreviewActions = el('div', 'thumbPreviewActions')
  const thumbLocateBtn = el('button', 'btn', '定位到FBX') as HTMLButtonElement
  const thumbSameRoleBtn = el('button', 'btn', '同类') as HTMLButtonElement
  const thumbSimilarBtn = el('button', 'btn', '相似') as HTMLButtonElement
  const thumbClearSimilarBtn = el('button', 'btn', '清除') as HTMLButtonElement
  const thumbDeleteBtn = el('button', 'btn', '删除') as HTMLButtonElement
  thumbClearSimilarBtn.style.display = 'none'
  thumbSameRoleBtn.title = '按当前角色类型筛选图集'
  thumbPreviewActions.append(thumbLocateBtn, thumbSameRoleBtn, thumbSimilarBtn, thumbClearSimilarBtn, thumbDeleteBtn)
  thumbPreviewMeta.append(thumbPreviewTitle, thumbPreviewSub, thumbRolePills, thumbPreviewActions)
  thumbPreview.append(thumbPreviewImg, thumbPreviewMeta)
  viewerArea.append(thumbPreview)

  const playBtn = el('button', 'btn', '播放') as HTMLButtonElement
  const renderModeBtn = el('button', 'btn', '剪影:关') as HTMLButtonElement
  const clayBtn = el('button', 'btn', '黏土:关') as HTMLButtonElement
  const shotBtn = el('button', 'btn', '截图') as HTMLButtonElement
  const alwaysTopBtn = el('button', 'btn', '置顶:关') as HTMLButtonElement
  const viewerFullBtn = el('button', 'btn', '进入全屏') as HTMLButtonElement
  const speedBtn = el('button', 'btn', '倍速:1x') as HTMLButtonElement
  const fpsSelect = el('select', 'clipSelect') as HTMLSelectElement
  const upAxisSelect = el('select', 'clipSelect') as HTMLSelectElement
  const fwdAxisSelect = el('select', 'clipSelect') as HTMLSelectElement
  const axisResetBtn = el('button', 'btn', '轴向:默认') as HTMLButtonElement
  const axisBtn = el('button', 'btn axisBtn', '轴向') as HTMLButtonElement
  const axisPopover = el('div', 'axisPopover') as HTMLDivElement
  const layoutResetBtn = el('button', 'btn', '恢复布局') as HTMLButtonElement
  const stepBackBtn = el('button', 'btn', '◀') as HTMLButtonElement
  const stepFwdBtn = el('button', 'btn', '▶') as HTMLButtonElement
  const clipSelect = el('select', 'clipSelect') as HTMLSelectElement
  const timeline = el('input', 'timeline') as HTMLInputElement
  timeline.type = 'range'
  timeline.min = '0'
  timeline.max = '1000'
  timeline.value = '0'
  const frameLabel = el('div', 'frameLabel', '帧: -/-') as HTMLDivElement
  const frameHud = el('div', 'frameHud', '-') as HTMLDivElement

  ;[
    { label: 'FPS 24', value: '24' },
    { label: 'FPS 30', value: '30' },
    { label: 'FPS 60', value: '60' }
  ].forEach((o) => {
    const opt = el('option', '', o.label) as HTMLOptionElement
    opt.value = o.value
    fpsSelect.append(opt)
  })
  fpsSelect.value = '30'

  ;[
    { label: '上轴: Y', value: 'Y' },
    { label: '上轴: Z', value: 'Z' }
  ].forEach((o) => {
    const opt = el('option', '', o.label) as HTMLOptionElement
    opt.value = o.value
    upAxisSelect.append(opt)
  })
  upAxisSelect.value = 'Y'

  ;[
    { label: '前向: +Z', value: 'Z' },
    { label: '前向: +X', value: 'X' }
  ].forEach((o) => {
    const opt = el('option', '', o.label) as HTMLOptionElement
    opt.value = o.value
    fwdAxisSelect.append(opt)
  })
  fwdAxisSelect.value = 'Z'

  topControls.append(renderModeBtn, clayBtn, shotBtn, alwaysTopBtn, viewerFullBtn)
  renderModeBtn.title = '剪影模式'
  clayBtn.title = '黏土模式'
  shotBtn.title = '截图'
  alwaysTopBtn.title = '窗口置顶'
  viewerFullBtn.title = '进入3D全屏，按 Esc 退出'
  const controlsLeft = el('div', 'controlsGroup left')
  controlsLeft.append(playBtn, speedBtn, stepBackBtn, stepFwdBtn, fpsSelect)
  const controlsRight = el('div', 'controlsGroup right')
  const axisRow = el('div', 'axisPopoverRow')
  const axisRow2 = el('div', 'axisPopoverRow')
  const axisRow3 = el('div', 'axisPopoverRow')
  axisRow.append(upAxisSelect)
  axisRow2.append(fwdAxisSelect)
  axisRow3.append(axisResetBtn)
  axisPopover.append(axisRow, axisRow2, axisRow3)
  controlsRight.append(axisBtn, layoutResetBtn)

  controlsBar.append(controlsLeft, timeline, controlsRight, frameLabel, frameHud, axisPopover)

  layout.append(browserArea, mainSplitter, viewerArea)
  app.append(layout, controlsBar)

  return {
    layout,
    browserArea,
    dirPane,
    filePane,
    browserSplitter,
    viewerArea,
    mainSplitter,
    controlsBar,
    pickBtn,
    rootLabel,
    recentFoldersSelect,
    searchInput,
    viewFbxBtn,
    viewThumbBtn,
    tagFilterRow,
    dirTree,
    fileListTitle,
    fileList,
    fileModelOnlyBtn,
    fileAnimOnlyBtn,
    tagInput,
    tagAddBtn,
    tagPills,
    takeFilterSelect,
    takeList,
    takeDock,
    viewerShell,
    viewerCanvas,
    viewport,
    overlayTop,
    overlayFile,
    overlayStatus,
    overlayMeta,
    topControls,
    thumbPreview,
    thumbPreviewImg,
    thumbPreviewTitle,
    thumbPreviewSub,
    thumbRolePills,
    thumbLocateBtn,
    thumbSameRoleBtn,
    thumbSimilarBtn,
    thumbClearSimilarBtn,
    thumbDeleteBtn,
    playBtn,
    renderModeBtn,
    clayBtn,
    shotBtn,
    alwaysTopBtn,
    viewerFullBtn,
    speedBtn,
    fpsSelect,
    upAxisSelect,
    fwdAxisSelect,
    axisResetBtn,
    axisBtn,
    axisPopover,
    layoutResetBtn,
    stepBackBtn,
    stepFwdBtn,
    clipSelect,
    timeline,
    frameLabel,
    frameHud
  }
}
