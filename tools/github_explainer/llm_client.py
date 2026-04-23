import json
from typing import Any

import requests
from requests import exceptions as req_exc


class LLMClient:
    def __init__(self, *, api_key: str, base_url: str, model: str):
        self._api_key = api_key
        self._base_url = base_url.rstrip("/")
        self._model = model

    def _try_parse_json(self, content: str) -> dict[str, Any] | None:
        if not content:
            return None
        s = content.strip()

        if s.startswith("```"):
            first_nl = s.find("\n")
            if first_nl != -1:
                s2 = s[first_nl + 1 :]
                end = s2.rfind("```")
                if end != -1:
                    s = s2[:end].strip()

        try:
            obj = json.loads(s)
            return obj if isinstance(obj, dict) else None
        except Exception:
            pass

        l = s.find("{")
        r = s.rfind("}")
        if l != -1 and r != -1 and r > l:
            candidate = s[l : r + 1]
            try:
                obj = json.loads(candidate)
                return obj if isinstance(obj, dict) else None
            except Exception:
                return None

        return None

    def _is_valid_report(self, report: dict[str, Any]) -> bool:
        if not isinstance(report, dict):
            return False
        verdict = report.get("verdict")
        if verdict not in {"recommend", "caution", "avoid"}:
            return False
        one_liner = report.get("one_liner")
        if not isinstance(one_liner, str) or not one_liner.strip():
            return False
        return True

    def _finalize_report(self, report: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(report, dict):
            return {"verdict": "caution", "one_liner": "模型输出异常", "confidence": 0.0}
        if report.get("verdict") not in {"recommend", "caution", "avoid"}:
            report["verdict"] = "caution"
        if not isinstance(report.get("one_liner"), str) or not report.get("one_liner"):
            report["one_liner"] = "模型未给出清晰的一句话结论"
        if not isinstance(report.get("can_do"), list):
            report["can_do"] = []
        if not isinstance(report.get("recommended_reasons"), list):
            report["recommended_reasons"] = []
        if not isinstance(report.get("cautions"), list):
            report["cautions"] = []
        if not isinstance(report.get("avoid_if"), list):
            report["avoid_if"] = []
        if not isinstance(report.get("how_to_use"), list):
            report["how_to_use"] = []
        if not isinstance(report.get("misunderstandings"), list):
            report["misunderstandings"] = []

        if isinstance(report.get("should_use_if"), list) and not report["recommended_reasons"]:
            report["recommended_reasons"] = report.get("should_use_if") or []
        if isinstance(report.get("setup_risks"), list) and not report["cautions"]:
            report["cautions"] = report.get("setup_risks") or []
        if isinstance(report.get("quickstart"), list) and not report["how_to_use"]:
            report["how_to_use"] = report.get("quickstart") or []

        if not isinstance(report.get("should_use_if"), list):
            report["should_use_if"] = []
        if not isinstance(report.get("quickstart"), list):
            report["quickstart"] = []
        if not isinstance(report.get("setup_risks"), list):
            report["setup_risks"] = []
        if not isinstance(report.get("maintenance"), dict):
            report["maintenance"] = {"activity_summary": "", "red_flags": []}
        if not isinstance(report["maintenance"].get("red_flags"), list):
            report["maintenance"]["red_flags"] = []
        if not isinstance(report["maintenance"].get("signals"), list):
            report["maintenance"]["signals"] = []
        if not isinstance(report.get("alternatives"), list):
            report["alternatives"] = []
        if not isinstance(report.get("confidence"), (int, float)):
            report["confidence"] = 0.0
        return report

    def create_report(self, payload: dict[str, Any]) -> dict[str, Any]:
        url = f"{self._base_url}/chat/completions"
        headers = {"Authorization": f"Bearer {self._api_key}", "Content-Type": "application/json"}

        system = (
            "你是“开源项目下载前筛选器”。"
            "输出必须是严格 JSON，不能包含 markdown，不能包含额外文本。"
            "你的目标是让不懂技术的人理解：这个项目到底能做什么，是否建议下载，为什么。"
        )

        user = {
            "task": "为仓库生成结论式报告，帮助用户决定是否值得下载/试用。",
            "output_format": {
                "verdict": "recommend|caution|avoid",
                "one_liner": "一句话解释：它是什么 + 有什么用（中文，尽量包含类型，例如工具/库/清单/框架）",
                "recommended_reasons": ["推荐理由（中文短句）"],
                "cautions": ["不推荐/注意事项（中文短句）"],
                "can_do": ["用户能马上用它做的事情（中文短句）"],
                "how_to_use": ["怎么用（3步，尽量可操作；没有就写“README 未提供明确步骤”）"],
                "avoid_if": ["不适合下载/别折腾的情况（中文短句）"],
                "misunderstandings": ["常见误解澄清（中文短句，可空）"],
                "maintenance": {
                    "activity_summary": "维护度一句话（中文）",
                    "signals": ["用于支撑维护度的信号（例如最近更新/issue/发布等，可空）"],
                    "red_flags": ["可能的红旗（例如长久未更新/issue 积压/仅概念无可跑代码等）"],
                },
                "alternatives": [
                    {"query": "用于搜索同类的关键词组合", "why": "为什么是同类/替代（中文）"}
                ],
                "confidence": 0.0
            },
            "input": payload,
            "rules": [
                "只能根据 input 提供的信息做判断；不确定就写在 red_flags 或 setup_risks 里，并降低 confidence。",
                "verdict 取值必须是 recommend/caution/avoid 之一。",
                "recommended_reasons/cautions/can_do/avoid_if 每项尽量 3-6 条，短句。",
                "how_to_use 固定 3 条步骤句，尽量可操作，不要编造命令。",
                "misunderstandings 可空；若该仓库不是可运行程序（例如清单/文档/规范），必须在 misunderstandings 或 cautions 中说明。",
                "alternatives 至少给 3 组 query，query 要可直接复制到 GitHub 搜索。",
            ],
        }

        body = {
            "model": self._model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": json.dumps(user, ensure_ascii=False)},
            ],
            "temperature": 0.2,
            "response_format": {"type": "json_object"},
        }

        timeout = (10, 120)
        try:
            r = requests.post(url, headers=headers, json=body, timeout=timeout)
        except req_exc.Timeout as e:
            try:
                r = requests.post(url, headers=headers, json=body, timeout=(10, 180))
            except req_exc.Timeout:
                return {"verdict": "caution", "one_liner": "LLM 请求超时", "raw": str(e), "confidence": 0.0}

        if r.status_code >= 400 and "response_format" in (r.text or ""):
            body.pop("response_format", None)
            try:
                r = requests.post(url, headers=headers, json=body, timeout=timeout)
            except req_exc.Timeout as e:
                return {"verdict": "caution", "one_liner": "LLM 请求超时", "raw": str(e), "confidence": 0.0}

        if r.status_code >= 400:
            raise RuntimeError(f"LLM API error {r.status_code}: {r.text[:500]}")
        data = r.json()
        content = data["choices"][0]["message"]["content"]
        parsed = self._try_parse_json(content)
        if parsed is not None and self._is_valid_report(parsed):
            return self._finalize_report(parsed)

        retry_user = dict(user)
        retry_user["rules"] = user["rules"] + [
            "必须严格输出 JSON 对象，不要输出 markdown，不要输出多余文字。",
            "verdict 只能是 recommend / caution / avoid 中之一，写其他值将视为错误。",
        ]
        body["messages"] = [
            {"role": "system", "content": system + "若无法满足要求，请仍输出合法 JSON，并将 verdict=avoid。"},
            {"role": "user", "content": json.dumps(retry_user, ensure_ascii=False)},
        ]
        try:
            r2 = requests.post(url, headers=headers, json=body, timeout=timeout)
        except req_exc.Timeout as e:
            return {"verdict": "caution", "one_liner": "LLM 请求超时", "raw": str(e), "confidence": 0.0}
        if r2.status_code >= 400:
            return {"verdict": "caution", "one_liner": "模型输出无法解析为 JSON", "raw": content, "confidence": 0.0}
        data2 = r2.json()
        content2 = data2["choices"][0]["message"]["content"]
        parsed2 = self._try_parse_json(content2)
        if parsed2 is not None:
            return self._finalize_report(parsed2)
        return {"verdict": "caution", "one_liner": "模型输出无法解析为 JSON", "raw": content2, "confidence": 0.0}
