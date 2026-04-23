from pyfbsdk import (
    FBAttachType,
    FBAddRegionParam,
    FBApplication,
    FBButton,
    FBEdit,
    FBEditNumber,
    FBLabel,
    FBLayout,
    FBMatrix,
    FBMessageBox,
    FBModelNull,
    FBSystem,
    FBVector3d,
)
import os

try:
    from pyfbsdk import FBAddTool, FBShowTool, FBCreateUniqueTool
except Exception:
    FBAddTool = None
    FBShowTool = None
    FBCreateUniqueTool = None

try:
    import pyfbsdk_additions as pya
except Exception:
    pya = None

if pya:
    FBAddTool = getattr(pya, "FBAddTool", FBAddTool)
    FBShowTool = getattr(pya, "FBShowTool", FBShowTool)
    FBCreateUniqueTool = getattr(pya, "FBCreateUniqueTool", FBCreateUniqueTool)


def _fmt_scale(s):
    t = ("%.6f" % float(s)).rstrip("0").rstrip(".")
    if t == "":
        t = "1"
    return t.replace(".", "p")


def _path_split(p):
    p = p.replace("\\", "/")
    i = p.rfind("/")
    if i < 0:
        return ("", p)
    return (p[: i + 1], p[i + 1 :])


def _path_no_ext(name):
    i = name.rfind(".")
    if i <= 0:
        return name
    return name[:i]


def _ensure_ext(name, ext):
    n = name.lower()
    e = ext.lower()
    if n.endswith(e):
        return name
    return name + ext


def _build_out_path(in_path, scale):
    d, fn = _path_split(in_path)
    base = _path_no_ext(fn)
    return d + _ensure_ext(base + "_rootScale_" + _fmt_scale(scale), ".fbx")

def _is_dir(p):
    try:
        return os.path.isdir(p)
    except Exception:
        return False

def _is_file(p):
    try:
        return os.path.isfile(p)
    except Exception:
        return False

def _build_out_dir_for_folder(folder, scale):
    return os.path.join(folder, "_rootScaled_" + _fmt_scale(scale).replace("p", "_"))


def _arp(v, attach):
    return FBAddRegionParam(v, attach, "")


def _add_region(ui, name, label, l_val, l_attach, t_val, t_attach, r_val, r_attach, b_val, b_attach):
    ui.AddRegion(
        name,
        label,
        _arp(l_val, l_attach),
        _arp(t_val, t_attach),
        _arp(r_val, r_attach),
        _arp(b_val, b_attach),
    )


def _find_child_by_name(root_model, name):
    try:
        for c in list(root_model.Children):
            if getattr(c, "Name", None) == name:
                return c
    except Exception:
        pass
    return None


def _parent_all_top_nodes_to(root_model, new_parent):
    try:
        children = list(root_model.Children)
    except Exception:
        children = []
    for c in children:
        if c == new_parent:
            continue
        try:
            c.Parent = new_parent
        except Exception:
            pass


def _apply_root_scale(scale, root_name="ScaleRoot"):
    sys = FBSystem()
    root = sys.Scene.RootModel
    scale_root = _find_child_by_name(root, root_name)
    if scale_root is None:
        scale_root = FBModelNull(root_name)
        try:
            scale_root.Parent = root
        except Exception:
            pass
    _parent_all_top_nodes_to(root, scale_root)
    s = float(scale)
    scale_root.Scaling = FBVector3d(s, s, s)
    return True


def _get_world_matrix(model):
    m = FBMatrix()
    try:
        model.GetMatrix(m, True)
        return m
    except Exception:
        pass
    try:
        model.GetMatrix(m)
        return m
    except Exception:
        return None


def _set_local_matrix(model, mat):
    try:
        model.SetMatrix(mat, True)
        return True
    except Exception:
        pass
    try:
        model.SetMatrix(mat)
        return True
    except Exception:
        return False


def _bake_scale_root_into_children(scale_root):
    try:
        children = list(scale_root.Children)
    except Exception:
        children = []
    mats = []
    for c in children:
        try:
            wm = _get_world_matrix(c)
            if wm is not None:
                mats.append((c, wm))
        except Exception:
            pass
    try:
        scale_root.Translation = FBVector3d(0.0, 0.0, 0.0)
    except Exception:
        pass
    try:
        scale_root.Rotation = FBVector3d(0.0, 0.0, 0.0)
    except Exception:
        pass
    try:
        scale_root.Scaling = FBVector3d(1.0, 1.0, 1.0)
    except Exception:
        pass
    ok = True
    for c, wm in mats:
        if not _set_local_matrix(c, wm):
            ok = False
    return ok


def _wire_ui(tool, layout, edit_path, edit_scale, lbl_out):
    def refresh_out():
        p = edit_path.Text
        if not p:
            lbl_out.Caption = "输出: -"
            return
        try:
            s = float(edit_scale.Value)
        except Exception:
            lbl_out.Caption = "输出: -"
            return
        if _is_dir(p):
            lbl_out.Caption = "输出: " + _build_out_dir_for_folder(p, s)
        else:
            lbl_out.Caption = "输出: -"

    def on_browse_folder(control, event):
        folder = None
        try:
            from pyfbsdk import FBFolderPopup

            dp = FBFolderPopup()
            dp.Caption = "选择文件夹"
            if dp.Execute():
                folder = dp.Path
        except Exception:
            folder = None

        if not folder:
            try:
                from pyfbsdk import FBFilePopup

                fp = FBFilePopup()
                fp.Caption = "选择任意 FBX（用于定位文件夹）"
                fp.Filter = "*.fbx"
                fp.Style = 1
                if fp.Execute():
                    folder = os.path.dirname(fp.FullFilename)
            except Exception:
                folder = None

        if folder:
            edit_path.Text = folder
        refresh_out()

    def on_apply(control, event):
        in_path = edit_path.Text
        if not in_path:
            FBMessageBox("FBX Root Scale", "请先选择文件夹。", "OK")
            return
        try:
            scale = float(edit_scale.Value)
        except Exception:
            FBMessageBox("FBX Root Scale", "缩放倍率无效。", "OK")
            return
        if not (scale > 0):
            FBMessageBox("FBX Root Scale", "缩放倍率必须 > 0。", "OK")
            return

        try:
            rx = float(edit_rx.Value)
            ry = float(edit_ry.Value)
            rz = float(edit_rz.Value)
        except Exception:
            FBMessageBox("FBX Root Scale", "旋转值无效。", "OK")
            return

        app = FBApplication()
        if _is_dir(in_path):
            folder = in_path
            out_dir = _build_out_dir_for_folder(folder, scale)
            try:
                os.makedirs(out_dir, exist_ok=True)
            except Exception:
                FBMessageBox("FBX Root Scale", "输出目录创建失败。", "OK")
                return

            files = []
            try:
                for name in os.listdir(folder):
                    if name.lower().endswith(".fbx"):
                        files.append(os.path.join(folder, name))
            except Exception:
                files = []

            if not files:
                FBMessageBox("FBX Root Scale", "该文件夹下没有 .fbx 文件。", "OK")
                return

            ok_count = 0
            fail_count = 0
            last_out = ""
            for f in files:
                out_path = os.path.join(out_dir, os.path.basename(_build_out_path(f, scale)))
                try:
                    app.FileNew()
                except Exception:
                    pass
                ok = False
                try:
                    ok = app.FileOpen(f)
                except Exception:
                    ok = False
                if not ok:
                    fail_count += 1
                    continue
                try:
                    _apply_root_scale(scale, root_name="ScaleRoot")
                    sys = FBSystem()
                    root = sys.Scene.RootModel
                    scale_root = _find_child_by_name(root, "ScaleRoot")
                    if scale_root:
                        scale_root.Rotation = FBVector3d(rx, ry, rz)
                        _bake_scale_root_into_children(scale_root)
                except Exception:
                    fail_count += 1
                    continue
                saved = False
                try:
                    saved = app.FileSave(out_path)
                except Exception:
                    saved = False
                if not saved:
                    fail_count += 1
                    continue
                ok_count += 1
                last_out = out_path

            FBMessageBox(
                "FBX Root Scale",
                "完成。\\n成功: %d\\n失败: %d\\n输出目录: %s\\n示例输出: %s" % (ok_count, fail_count, out_dir, last_out),
                "OK",
            )
            return

        FBMessageBox("FBX Root Scale", "路径不是文件夹，请重新选择。", "OK")
        return

    btn_browse_folder = FBButton()
    btn_browse_folder.Caption = "选择文件夹..."
    btn_apply = FBButton()
    btn_apply.Caption = "一键缩放并导出"

    lbl1 = FBLabel()
    lbl1.Caption = "FBX 路径:"
    lbl2 = FBLabel()
    lbl2.Caption = "缩放倍率:"
    lbl3 = FBLabel()
    lbl3.Caption = "根旋转(X/Y/Z):"

    edit_rx = FBEditNumber()
    edit_ry = FBEditNumber()
    edit_rz = FBEditNumber()
    try:
        edit_rx.Value = 0.0
        edit_ry.Value = 0.0
        edit_rz.Value = 0.0
    except Exception:
        pass

    _add_region(layout, "r1l", "r1l", 10, FBAttachType.kFBAttachLeft, 10, FBAttachType.kFBAttachTop, 80, FBAttachType.kFBAttachLeft, 34, FBAttachType.kFBAttachTop)
    _add_region(layout, "r1e", "r1e", 90, FBAttachType.kFBAttachLeft, 10, FBAttachType.kFBAttachTop, 10, FBAttachType.kFBAttachRight, 34, FBAttachType.kFBAttachTop)
    layout.SetControl("r1l", lbl1)
    layout.SetControl("r1e", edit_path)

    _add_region(layout, "r1b", "r1b", 10, FBAttachType.kFBAttachLeft, 38, FBAttachType.kFBAttachTop, 10, FBAttachType.kFBAttachRight, 62, FBAttachType.kFBAttachTop)
    layout.SetControl("r1b", btn_browse_folder)

    _add_region(layout, "r2l", "r2l", 10, FBAttachType.kFBAttachLeft, 72, FBAttachType.kFBAttachTop, 80, FBAttachType.kFBAttachLeft, 96, FBAttachType.kFBAttachTop)
    _add_region(layout, "r2e", "r2e", 90, FBAttachType.kFBAttachLeft, 72, FBAttachType.kFBAttachTop, 220, FBAttachType.kFBAttachLeft, 96, FBAttachType.kFBAttachTop)
    _add_region(layout, "r2o", "r2o", 240, FBAttachType.kFBAttachLeft, 72, FBAttachType.kFBAttachTop, 10, FBAttachType.kFBAttachRight, 96, FBAttachType.kFBAttachTop)
    layout.SetControl("r2l", lbl2)
    layout.SetControl("r2e", edit_scale)
    layout.SetControl("r2o", lbl_out)

    _add_region(layout, "r3l", "r3l", 10, FBAttachType.kFBAttachLeft, 100, FBAttachType.kFBAttachTop, 120, FBAttachType.kFBAttachLeft, 124, FBAttachType.kFBAttachTop)
    _add_region(layout, "r3x", "r3x", 130, FBAttachType.kFBAttachLeft, 100, FBAttachType.kFBAttachTop, 200, FBAttachType.kFBAttachLeft, 124, FBAttachType.kFBAttachTop)
    _add_region(layout, "r3y", "r3y", 210, FBAttachType.kFBAttachLeft, 100, FBAttachType.kFBAttachTop, 280, FBAttachType.kFBAttachLeft, 124, FBAttachType.kFBAttachTop)
    _add_region(layout, "r3z", "r3z", 290, FBAttachType.kFBAttachLeft, 100, FBAttachType.kFBAttachTop, 360, FBAttachType.kFBAttachLeft, 124, FBAttachType.kFBAttachTop)
    layout.SetControl("r3l", lbl3)
    layout.SetControl("r3x", edit_rx)
    layout.SetControl("r3y", edit_ry)
    layout.SetControl("r3z", edit_rz)

    _add_region(layout, "r4", "r4", 10, FBAttachType.kFBAttachLeft, 132, FBAttachType.kFBAttachTop, 10, FBAttachType.kFBAttachRight, 166, FBAttachType.kFBAttachTop)
    layout.SetControl("r4", btn_apply)

    btn_browse_folder.OnClick.Add(on_browse_folder)
    btn_apply.OnClick.Add(on_apply)

    refresh_out()


def show_tool():
    global FBX_RootScale_Tool_Instance
    try:
        if FBX_RootScale_Tool_Instance:
            try:
                if FBShowTool:
                    FBShowTool(FBX_RootScale_Tool_Instance)
                else:
                    FBX_RootScale_Tool_Instance.Show()
            except Exception:
                pass
            return FBX_RootScale_Tool_Instance
    except Exception:
        pass

    if not FBCreateUniqueTool:
        FBMessageBox("FBX Root Scale", "FBCreateUniqueTool 不可用。请确认已安装/可导入 pyfbsdk_additions。", "OK")
        return None

    tool = FBCreateUniqueTool("FBX Root Scale")
    try:
        tool.StartSizeX = 520
        tool.StartSizeY = 220
    except Exception:
        pass

    layout = FBLayout()
    _add_region(tool, "main", "main", 5, FBAttachType.kFBAttachLeft, 5, FBAttachType.kFBAttachTop, 5, FBAttachType.kFBAttachRight, 5, FBAttachType.kFBAttachBottom)
    tool.SetControl("main", layout)

    edit_path = FBEdit()
    edit_scale = FBEditNumber()
    try:
        edit_scale.Value = 1.0
    except Exception:
        pass
    lbl_out = FBLabel()
    lbl_out.Caption = "输出: -"

    _wire_ui(tool, layout, edit_path, edit_scale, lbl_out)

    FBX_RootScale_Tool_Instance = tool

    def _try_show():
        try:
            if FBShowTool:
                try:
                    FBShowTool(tool)
                    return True
                except Exception:
                    pass
                try:
                    FBShowTool("FBX Root Scale")
                    return True
                except Exception:
                    pass
            try:
                tool.Show()
                return True
            except Exception:
                return False
        except Exception:
            return False

    try:
        if FBAddTool:
            FBAddTool(tool)
    except Exception:
        pass

    shown = _try_show()
    if not shown:
        sys = FBSystem()
        fired = {"v": False}

        def _on_idle(control, event):
            if fired["v"]:
                return
            fired["v"] = True
            try:
                sys.OnUIIdle.Remove(_on_idle)
            except Exception:
                pass
            if not _try_show():
                FBMessageBox(
                    "FBX Root Scale",
                    "工具已创建但未能自动弹出。\n请在 MotionBuilder 菜单 Window/Tools 中找到 'FBX Root Scale' 并手动打开。",
                    "OK",
                )

        try:
            sys.OnUIIdle.Add(_on_idle)
        except Exception:
            FBMessageBox(
                "FBX Root Scale",
                "工具已创建但未能自动弹出。\n请在 MotionBuilder 菜单 Window/Tools 中找到 'FBX Root Scale' 并手动打开。",
                "OK",
            )
    return tool


show_tool()
