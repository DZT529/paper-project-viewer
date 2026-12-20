# -*- coding: utf-8 -*-
"""工作台窗口：左侧目录树，右侧嵌入审阅页面。

pywebview + Edge WebView2。页面由本包自己的 index.html 驱动，
通过 window.pywebview.api.* 调 Python；审阅页面用 iframe 加载生成的 HTML。
"""
import json
import sys
import tempfile
import threading
from pathlib import Path

import webview

from . import project
from .acp import AgentPanel

UI = Path(__file__).with_name("ui.html")
OUT_DIR = Path(tempfile.gettempdir()) / "paper-project-viewer"


class Api:
    def __init__(self, agent: AgentPanel):
        self.agent = agent
        self.root = None
        self.window = None

    def pick_folder(self):
        picked = self.window.create_file_dialog(webview.FOLDER_DIALOG)
        if not picked:
            return None
        return self.load(str(Path(picked[0]).resolve()))

    def load(self, root):
        self.root = root
        self.agent.set_root(root)
        return {"root": root, "children": project.tree(root)}

    def children(self, path):
        return project.tree(path)

    def open_text(self, path):
        return project.read_text(self.root, path)

    def build_review(self):
        OUT_DIR.mkdir(parents=True, exist_ok=True)
        out = project.render(self.root, OUT_DIR / (Path(self.root).name + ".html"))
        return str(out)

    def summary(self):
        return project.analyze(self.root)

    def ask(self, text):
        """把用户的指令和当前审阅上下文交给选中的 ACP agent。"""
        return self.agent.send(text)

    def agent_status(self):
        return self.agent.status()

    def set_agent(self, name):
        return self.agent.select(name)


def run(start=None):
    agent = AgentPanel()
    api = Api(agent)
    window = webview.create_window(
        "Paper Project Viewer",
        html=UI.read_text(encoding="utf-8"),
        js_api=api,
        width=1280,
        height=860,
        min_size=(940, 620),
    )
    api.window = window
    webview.start(gui="edgechromium")
    agent.shutdown()