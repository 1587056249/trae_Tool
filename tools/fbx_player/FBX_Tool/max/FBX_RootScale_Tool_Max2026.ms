global FBX_RootScale_Tool_Max2026

fn _safeMakeDir dir =
(
    if dir == undefined or dir == "" then false
    else
    (
        if (doesFileExist dir) then true
        else
        (
            makeDir dir
            doesFileExist dir
        )
    )
)

fn _fmtScaleForName s =
(
    local t = formattedPrint s format:"%.6f"
    while (t.count > 0 and t[t.count] == "0") do t = substring t 1 (t.count - 1)
    if (t.count > 0 and t[t.count] == ".") do t = substring t 1 (t.count - 1)
    if t == "" then t = "1"
    substituteString t "." "p"
)

fn _buildOutPath inFile scale outDir =
(
    local base = getFilenameFile inFile
    local folder = if outDir != undefined and outDir != "" then outDir else (getFilenamePath inFile)
    if folder[folder.count] != "\\" do folder += "\\"
    folder + base + "_rootScale_" + (_fmtScaleForName scale) + ".fbx"
)

fn _fbxImport filePath =
(
    try(FBXImporterSetParam "Animation" true)catch()
    try(FBXImporterSetParam "Cameras" false)catch()
    try(FBXImporterSetParam "Lights" false)catch()
    try(FBXImporterSetParam "Shapes" true)catch()
    try(FBXImporterSetParam "Skin" true)catch()
    try(FBXImporterSetParam "BakeAnimationLayers" true)catch()
    try(FBXImporterSetParam "Materials" false)catch()
    try(FBXImporterSetParam "Textures" false)catch()
    try(FBXImporterSetParam "EmbeddedTextures" false)catch()
    importFile filePath #noPrompt using:FBXIMP

    for n in geometry where (isValidNode n) do
    (
        try(n.material = undefined)catch()
    )
)

fn _fbxExport outPath bake:true =
(
    try(FBXExporterSetParam "ASCII" false)catch()
    try(FBXExporterSetParam "Animation" bake)catch()
    try(FBXExporterSetParam "BakeAnimation" bake)catch()
    try(FBXExporterSetParam "Cameras" false)catch()
    try(FBXExporterSetParam "Lights" false)catch()
    try(FBXExporterSetParam "Shapes" true)catch()
    try(FBXExporterSetParam "Skin" true)catch()
    try(FBXExporterSetParam "SmoothingGroups" true)catch()
    try(FBXExporterSetParam "Triangulate" false)catch()
    try(FBXExporterSetParam "UpAxis" "Y")catch()
    try(FBXExporterSetParam "Materials" false)catch()
    try(FBXExporterSetParam "Textures" false)catch()
    try(FBXExporterSetParam "EmbeddedTextures" false)catch()
    exportFile outPath #noPrompt using:FBXEXP
)

fn _collectTopLevelNodes =
(
    local arr = #()
    for n in objects where (isValidNode n) do
    (
        if n.parent == undefined do append arr n
    )
    arr
)

fn _applyRootScale scale rootName:"ScaleRoot" =
(
    local s = scale as float
    if (s <= 0.0) then return false

    local top = _collectTopLevelNodes()
    if top.count == 0 then return false

    local root = Dummy name:rootName
    root.parent = undefined
    root.pos = [0,0,0]
    root.rotation = quat 0 0 0 1
    root.scale = [1,1,1]

    for n in top do
    (
        if isValidNode n and n != root do
        (
            try(n.parent = root)catch()
        )
    )

    root.scale = [s,s,s]
    true
)

fn _processOneFBX inFile outDir scale bake:true =
(
    if (doesFileExist inFile) == false then return false
    if (_safeMakeDir outDir) == false then return false

    local outFile = _buildOutPath inFile scale outDir
    resetMaxFile #noPrompt
    _fbxImport inFile
    local ok = _applyRootScale scale
    if ok == false then
    (
        resetMaxFile #noPrompt
        return false
    )
    _fbxExport outFile bake:bake
    resetMaxFile #noPrompt
    outFile
)

fn _processFolder inDir outDir scale bake:true =
(
    local files = (getFiles (inDir + "\\*.fbx")) + (getFiles (inDir + "\\*.FBX"))
    local okCount = 0
    local failCount = 0
    for f in files do
    (
        local r = _processOneFBX f outDir scale bake:bake
        if r == false then failCount += 1 else okCount += 1
    )
    #(okCount, failCount)
)

rollout FBXRootScaleRollout "FBX Root Scale (Max 2026)" width:520
(
    group "输入"
    (
        editText edtIn "FBX/目录:" width:420
        button btnPickFile "选择FBX" width:80 across:2
        button btnPickDir "选择目录" width:80
    )

    group "输出"
    (
        editText edtOut "输出目录:" width:420
        button btnPickOut "选择输出目录" width:80
    )

    group "参数"
    (
        spinner spnScale "根级缩放倍率:" range:[0.000001,1000000,1.0] type:#float
        checkbox chkBake "导出Bake动画" checked:true
    )

    group "执行"
    (
        button btnRunOne "处理单个FBX" width:160 across:2
        button btnRunFolder "批量处理目录" width:160
        label lbl "状态: -" width:480
    )

    on btnPickFile pressed do
    (
        local f = getOpenFileName caption:"选择 FBX" types:"FBX(*.fbx;*.FBX)|*.fbx;*.FBX|"
        if f != undefined do edtIn.text = f
    )

    on btnPickDir pressed do
    (
        local d = getSavePath caption:"选择输入目录"
        if d != undefined do edtIn.text = d
    )

    on btnPickOut pressed do
    (
        local d = getSavePath caption:"选择输出目录"
        if d != undefined do edtOut.text = d
    )

    on btnRunOne pressed do
    (
        local inPath = edtIn.text
        local outDir = edtOut.text
        if outDir == "" then
        (
            lbl.text = "状态: 请先选择输出目录"
            return()
        )
        lbl.text = "状态: 处理中..."
        local r = _processOneFBX inPath (outDir + "\\") spnScale.value bake:chkBake.checked
        if r == false then
            lbl.text = "状态: 失败（导入/导出器/路径/权限/场景结构）"
        else
            lbl.text = ("状态: 完成 -> " + r)
    )

    on btnRunFolder pressed do
    (
        local inDir = edtIn.text
        local outDir = edtOut.text
        if outDir == "" then
        (
            lbl.text = "状态: 请先选择输出目录"
            return()
        )
        lbl.text = "状态: 批量处理中..."
        local r = _processFolder inDir (outDir + "\\") spnScale.value bake:chkBake.checked
        lbl.text = ("状态: 完成，成功 " + r[1] as string + "，失败 " + r[2] as string)
    )
)

try(destroyDialog FBXRootScaleRollout)catch()
createDialog FBXRootScaleRollout

