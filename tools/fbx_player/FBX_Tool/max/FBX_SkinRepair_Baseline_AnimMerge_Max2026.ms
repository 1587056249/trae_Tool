global FBX_SkinRepair_Baseline_AnimMerge_Max2026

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

fn _hasSkinModifier node =
(
    for m in node.modifiers where (classof m == Skin) do return m
    undefined
)

fn _getAllGeometryNodes =
(
    local arr = #()
    for n in geometry do
    (
        if (isValidNode n) and (not n.isHidden) do append arr n
    )
    arr
)

fn _qsortWeightDesc x y = (x[2] > y[2])

fn _isFiniteNumber v =
(
    if v == undefined then false
    else
    (
        if (classof v != Float) and (classof v != Integer) then false
        else
        (
            if v != v then false
            else
            (
                local a = abs v
                (a < 1e30)
            )
        )
    )
)

fn _sanitizeSkinModifier sk boneLimit:4 =
(
    if sk == undefined then return false
    local changed = false
    try(skinOps.SetBoneAffectLimit sk boneLimit)catch()

    local vCount = try(skinOps.GetNumberVertices sk)catch(0)
    if vCount <= 0 then return changed

    for v = 1 to vCount do
    (
        local wc = try(skinOps.GetVertexWeightCount sk v)catch(0)
        if wc <= 0 then continue

        local pairs = #()
        local sumw = 0.0

        for i = 1 to wc do
        (
            local bid = try(skinOps.GetVertexWeightBoneID sk v i)catch(-1)
            local w = try(skinOps.GetVertexWeight sk v i)catch(0.0)
            if (bid > 0) and (w > 0) and (_isFiniteNumber w) do
            (
                append pairs #(bid, w)
                sumw += w
            )
        )

        if pairs.count == 0 then continue

        qsort pairs _qsortWeightDesc
        if pairs.count > boneLimit then
        (
            pairs = for i=1 to boneLimit collect pairs[i]
            changed = true
        )

        sumw = 0.0
        for p in pairs do sumw += p[2]
        if sumw <= 0.0 then continue

        for i = 1 to pairs.count do pairs[i][2] = pairs[i][2] / sumw
        try(skinOps.ReplaceVertexWeights sk v (for p in pairs collect p[1]) (for p in pairs collect p[2]))catch()
    )

    try(skinOps.NormalizeWeights sk)catch()
    true
)

fn _sanitizeSceneSkin boneLimit:4 =
(
    local nodes = _getAllGeometryNodes()
    local skinned = 0
    for n in nodes do
    (
        local sk = _hasSkinModifier n
        if sk != undefined do
        (
            _sanitizeSkinModifier sk boneLimit:boneLimit
            skinned += 1
        )
    )
    skinned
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

fn _fbxExport outPath bake:true includeMesh:true =
(
    try(FBXExporterSetParam "ASCII" false)catch()
    try(FBXExporterSetParam "Animation" bake)catch()
    try(FBXExporterSetParam "BakeAnimation" bake)catch()
    try(FBXExporterSetParam "Cameras" false)catch()
    try(FBXExporterSetParam "Lights" false)catch()
    try(FBXExporterSetParam "Shapes" true)catch()
    try(FBXExporterSetParam "Skin" includeMesh)catch()
    try(FBXExporterSetParam "SmoothingGroups" true)catch()
    try(FBXExporterSetParam "Triangulate" false)catch()
    try(FBXExporterSetParam "UpAxis" "Y")catch()
    try(FBXExporterSetParam "Materials" false)catch()
    try(FBXExporterSetParam "Textures" false)catch()
    try(FBXExporterSetParam "EmbeddedTextures" false)catch()
    exportFile outPath #noPrompt using:FBXEXP
)

fn _getBonesInScene =
(
    local arr = #()
    for n in objects where (isValidNode n) do
    (
        if (superClassOf n == helper) and (classOf n == BoneGeometry) do append arr n
        if (classOf n == Bone) do append arr n
    )
    arr
)

fn _freezePoseAtFrame frameNum =
(
    local t = frameNum * ticksPerFrame
    local bones = _getBonesInScene()
    if bones.count == 0 then return 0

    for b in bones do
    (
        local tm = at time t b.transform
        try(b.position.controller = Position_XYZ())catch()
        try(b.rotation.controller = Euler_XYZ())catch()
        try(b.scale.controller = Bezier_Scale())catch()
        b.transform = tm
    )
    bones.count
)

fn _indexByName nodes =
(
    local d = dotNetObject "System.Collections.Generic.Dictionary`2[System.String, System.Int32]"
    for i = 1 to nodes.count do
    (
        local n = nodes[i]
        if isValidNode n do
        (
            local k = (n.name as string)
            if (not d.ContainsKey k) do d.Add k i
        )
    )
    d
)

fn _copyBoneControllersByName fromBones toBones =
(
    local idx = _indexByName fromBones
    local copied = 0
    for b in toBones do
    (
        if not isValidNode b do continue
        local k = (b.name as string)
        if (idx.ContainsKey k) do
        (
            local src = fromBones[(idx.Item[k] as integer)]
            if isValidNode src do
            (
                try(b.position.controller = copy src.position.controller)catch()
                try(b.rotation.controller = copy src.rotation.controller)catch()
                try(b.scale.controller = copy src.scale.controller)catch()
                copied += 1
            )
        )
    )
    copied
)

fn _findSceneNodesSnapshot =
(
    local arr = #()
    for n in objects where (isValidNode n) do append arr n
    arr
)

fn _deleteNodes nodes =
(
    for n in nodes do
    (
        if isValidNode n do try(delete n)catch()
    )
)

fn _frameToTick f = (f * ticksPerFrame)
fn _tickToFrame t = (t / ticksPerFrame) as integer

fn _collectSkinBonesFromScene =
(
    local nameSet = dotNetObject "System.Collections.Generic.HashSet`1[System.String]"
    local bones = #()
    for n in geometry where (isValidNode n) do
    (
        local sk = _hasSkinModifier n
        if sk == undefined then continue
        local bc = try(skinOps.GetNumberBones sk)catch(0)
        if bc <= 0 then continue
        for i = 1 to bc do
        (
            local bn = try(skinOps.GetBoneName sk i 0)catch(undefined)
            if bn == undefined then continue
            local key = bn as string
            if (not nameSet.Contains key) do
            (
                nameSet.Add key
                local node = getNodeByName key
                if isValidNode node do append bones node
            )
        )
    )
    bones
)

fn _bonePoseSnapshot bones t =
(
    local poses = #()
    for b in bones do
    (
        if not isValidNode b then
        (
            append poses undefined
        )
        else
        (
            local tm = at time t b.transform
            local p = tm.translation
            local q = quat tm
            append poses #(p, q)
        )
    )
    poses
)

fn _poseMotionDelta a b =
(
    local maxPos = 0.0
    local maxRot = 0.0
    local n = amin #(a.count, b.count)
    for i = 1 to n do
    (
        local pa = a[i]
        local pb = b[i]
        if pa == undefined or pb == undefined then continue
        local dp = distance pa[1] pb[1]
        if dp > maxPos do maxPos = dp
        local qa = pa[2]
        local qb = pb[2]
        local dot = abs (qa.x*qb.x + qa.y*qb.y + qa.z*qb.z + qa.w*qb.w)
        local dr = 1.0 - dot
        if dr > maxRot do maxRot = dr
    )
    #(maxPos, maxRot)
)

fn _detectActiveFrameRange bones startFrame endFrame pad:1 posEps:0.0005 rotEps:0.0005 =
(
    if endFrame <= startFrame then return #(startFrame, endFrame)
    local prev = _bonePoseSnapshot bones (_frameToTick startFrame)
    local first = undefined
    local last = undefined
    for f = (startFrame + 1) to endFrame do
    (
        local cur = _bonePoseSnapshot bones (_frameToTick f)
        local d = _poseMotionDelta prev cur
        if (d[1] > posEps) or (d[2] > rotEps) do
        (
            if first == undefined do first = (f - 1)
            last = f
        )
        prev = cur
    )
    if first == undefined then #(startFrame, endFrame)
    else
    (
        local s = amax #(startFrame, first - pad)
        local e = amin #(endFrame, last + pad)
        #(s, e)
    )
)

fn _fbxExportRange outPath bake:true includeMesh:true startFrame:0 endFrame:0 =
(
    local oldRange = animationRange
    local sT = _frameToTick startFrame
    local eT = _frameToTick endFrame
    animationRange = interval sT eT

    try(FBXExporterSetParam "BakeAnimation" bake)catch()
    try(FBXExporterSetParam "Animation" bake)catch()
    try(FBXExporterSetParam "BakeFrameStart" startFrame)catch()
    try(FBXExporterSetParam "BakeFrameEnd" endFrame)catch()
    try(FBXExporterSetParam "StartFrame" startFrame)catch()
    try(FBXExporterSetParam "EndFrame" endFrame)catch()
    try(FBXExporterSetParam "FrameStart" startFrame)catch()
    try(FBXExporterSetParam "FrameEnd" endFrame)catch()
    try(FBXExporterSetParam "ResampleAnimation" true)catch()

    _fbxExport outPath bake:bake includeMesh:includeMesh
    animationRange = oldRange
)

fn _createBaselineFromFBX inFile outDir frameNum:0 boneLimit:4 =
(
    if (doesFileExist inFile) == false then return false
    if (_safeMakeDir outDir) == false then return false

    local outFile = outDir + (getFilenameFile inFile) + "_TPose_SK_fixed.fbx"

    resetMaxFile #noPrompt
    _fbxImport inFile

    _freezePoseAtFrame frameNum
    _sanitizeSceneSkin boneLimit:boneLimit

    _fbxExport outFile bake:false includeMesh:true
    resetMaxFile #noPrompt
    outFile
)

fn _mergeAnimOnBaseline baselineFbx animFbx outDir boneLimit:4 bake:true autoCrop:true pad:1 manualStart:0 manualEnd:0 =
(
    if (doesFileExist baselineFbx) == false then return false
    if (doesFileExist animFbx) == false then return false
    if (_safeMakeDir outDir) == false then return false

    local outFile = outDir + (getFilenameFile animFbx) + "_onBaseline.fbx"

    resetMaxFile #noPrompt
    _fbxImport baselineFbx
    local baselineBones = _getBonesInScene()
    _sanitizeSceneSkin boneLimit:boneLimit

    local beforeNodes = _findSceneNodesSnapshot()
    _fbxImport animFbx

    local afterNodes = _findSceneNodesSnapshot()
    local newNodes = for n in afterNodes where (findItem beforeNodes n) == 0 collect n

    local animBones = #()
    for n in newNodes where (isValidNode n) do
    (
        if (superClassOf n == helper) and (classOf n == BoneGeometry) do append animBones n
        if (classOf n == Bone) do append animBones n
    )

    _copyBoneControllersByName animBones baselineBones
    _deleteNodes newNodes

    local bonesForRange = _collectSkinBonesFromScene()
    local sF = _tickToFrame animationRange.start
    local eF = _tickToFrame animationRange.end
    if autoCrop and bonesForRange.count > 0 then
    (
        local r = _detectActiveFrameRange bonesForRange sF eF pad:pad
        sF = r[1]
        eF = r[2]
    )
    else
    (
        if manualEnd > manualStart do
        (
            sF = manualStart
            eF = manualEnd
        )
    )

    _fbxExportRange outFile bake:bake includeMesh:true startFrame:sF endFrame:eF
    resetMaxFile #noPrompt
    outFile
)

fn _batchMergeAnims baselineFbx animDir outDir boneLimit:4 bake:true autoCrop:true pad:1 manualStart:0 manualEnd:0 =
(
    local pattern1 = animDir + "\\*.fbx"
    local pattern2 = animDir + "\\*.FBX"
    local files = (getFiles pattern1) + (getFiles pattern2)
    local okCount = 0
    local failCount = 0
    for f in files do
    (
        local r = _mergeAnimOnBaseline baselineFbx f outDir boneLimit:boneLimit bake:bake autoCrop:autoCrop pad:pad manualStart:manualStart manualEnd:manualEnd
        if r == false then failCount += 1 else okCount += 1
    )
    #(okCount, failCount)
)

rollout FBXRepairRollout "FBX 基准SK & 动画合并 (Max 2026)" width:560
(
    group "基准SK"
    (
        editText edtBaseSrc "源FBX(含网格+Skin+骨架):" width:470
        spinner spnFrame "取姿势帧(帧):" range:[0,100000,0] type:#integer
        spinner spnLimit "最大骨骼影响数:" range:[1,8,4] type:#integer
        button btnPickBase "选择源FBX" width:120
        editText edtBaseOut "输出目录:" width:470
        button btnPickBaseOut "选择输出目录" width:120
        button btnMakeBase "生成基准SK(FBX)" width:200
    )

    group "动画合并"
    (
        editText edtBaseline "基准SK FBX:" width:470
        button btnPickBaseline "选择基准SK" width:120
        editText edtAnimDir "动画FBX目录(骨架):" width:470
        button btnPickAnimDir "选择动画目录" width:120
        checkbox chkBake "导出Bake动画" checked:true
        checkbox chkAutoCrop "自动裁剪有效帧" checked:true
        spinner spnPad "前后扩展(帧):" range:[0,30,1] type:#integer
        spinner spnStart "手动起始帧:" range:[0,100000,0] type:#integer
        spinner spnEnd "手动结束帧:" range:[0,100000,0] type:#integer
        editText edtAnimOut "输出目录:" width:470
        button btnPickAnimOut "选择输出目录" width:120
        button btnBatch "批量合并导出" width:200
    )

    label lbl "状态: -" width:540

    on btnPickBase pressed do
    (
        local f = getOpenFileName caption:"选择源FBX" types:"FBX(*.fbx;*.FBX)|*.fbx;*.FBX|"
        if f != undefined do edtBaseSrc.text = f
    )

    on btnPickBaseOut pressed do
    (
        local d = getSavePath caption:"选择输出目录"
        if d != undefined do edtBaseOut.text = d
    )

    on btnMakeBase pressed do
    (
        if edtBaseSrc.text == "" or edtBaseOut.text == "" then
        (
            lbl.text = "状态: 请先选择源FBX与输出目录"
            return()
        )
        lbl.text = "状态: 生成基准中..."
        local outFile = _createBaselineFromFBX edtBaseSrc.text (edtBaseOut.text + "\\") frameNum:spnFrame.value boneLimit:spnLimit.value
        if outFile == false then
            lbl.text = "状态: 失败（导入器/路径/权限）"
        else
        (
            edtBaseline.text = outFile
            lbl.text = ("状态: 完成 -> " + outFile)
        )
    )

    on btnPickBaseline pressed do
    (
        local f = getOpenFileName caption:"选择基准SK FBX" types:"FBX(*.fbx;*.FBX)|*.fbx;*.FBX|"
        if f != undefined do edtBaseline.text = f
    )

    on btnPickAnimDir pressed do
    (
        local d = getSavePath caption:"选择动画目录"
        if d != undefined do edtAnimDir.text = d
    )

    on btnPickAnimOut pressed do
    (
        local d = getSavePath caption:"选择输出目录"
        if d != undefined do edtAnimOut.text = d
    )

    on btnBatch pressed do
    (
        if edtBaseline.text == "" or edtAnimDir.text == "" or edtAnimOut.text == "" then
        (
            lbl.text = "状态: 请先选择基准SK、动画目录、输出目录"
            return()
        )
        lbl.text = "状态: 批量合并中..."
        local r = _batchMergeAnims edtBaseline.text edtAnimDir.text (edtAnimOut.text + "\\") boneLimit:spnLimit.value bake:chkBake.checked autoCrop:chkAutoCrop.checked pad:spnPad.value manualStart:spnStart.value manualEnd:spnEnd.value
        lbl.text = ("状态: 完成，成功 " + r[1] as string + "，失败 " + r[2] as string)
    )
)

try(destroyDialog FBXRepairRollout)catch()
createDialog FBXRepairRollout
