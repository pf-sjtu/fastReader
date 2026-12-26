"""
批量处理器
负责执行批量电子书处理流程
"""

import time
import sys
import os
import shutil
from typing import Optional
import random
import tempfile

from .config import Config, active_provider, resolve_fallback_providers
from .webdav_client import WebDAVClientWrapper, WebDAVProbeError
from .ai_client import create_ai_client, create_ai_client_for_provider, AIClient
from .fallback_client import FallbackAIClient
from .model_quirks import QuirkStore
from .prompts import PromptTemplates, resolve_prompts_dir
from .retry import RetryPolicy
from .checkpoint import ChapterCheckpoint
from .run_usage import RunUsage
from .formatter import ResultFormatter, build_metadata
from .logger import Logger
from .chapter_extractor import ChapterExtractorFactory, Chapter
from .preflight import block_reason, format_of, run_preflight, summary_line
from .models import BookFile, BatchResult, ProcessingResult
from . import batch_report
from .chapter_summarizer import (
    FAILED_CHAPTER_RATIO_LIMIT, ChapterOutcome, post_process, summarize_chapters,
)

__all__ = ["BatchProcessor", "ChapterOutcome", "FAILED_CHAPTER_RATIO_LIMIT"]


class BatchProcessor:
    """批量处理器"""

    def __init__(self, config: Config, logger: Logger, auto_confirm: bool = False,
                 checkpoint_policy: Optional[str] = None):
        self.config = config
        self.logger = logger
        # 无人值守（计划任务 / 后台）运行时跳过「按 Enter 开始」
        self.auto_confirm = auto_confirm
        self.checkpoint_policy = checkpoint_policy
        self.webdav = WebDAVClientWrapper(config.webdav, logger)

        # Prompt 模板：配置 promptVersionConfig > 共享 YAML
        self.prompt_templates = PromptTemplates(
            prompt_config=config.prompts,
            prompts_dir=resolve_prompts_dir(config.advanced.promptsDir),
        )
        retry_policy = RetryPolicy(
            max_retries=config.batch.maxRetries, delays=list(config.batch.retryDelays)
        )
        # 模型参数怪癖：配置了 FASTREADER_SERVER_URL + FASTREADER_APP_PASSWORD 时与浏览器共用后端存档
        self.quirks = QuirkStore.from_env(logger)
        if self.quirks.enabled:
            n = self.quirks.load()
            logger.info(f"已载入后端模型参数存档 {n} 条")
        primary = create_ai_client(
            config.ai, logger, self.prompt_templates,
            retry_policy=retry_policy,
            timeout=config.advanced.requestTimeout,
            exchange_rate=config.advanced.exchangeRate,
            quirks=self.quirks,
        )
        # 内容审核兜底链：主模型被拦下时改用备用模型重跑（国产服务商对政治/历史题材会审核）
        fallback_clients = []
        for provider in resolve_fallback_providers(config.ai, config.batch.fallbackModels):
            client = create_ai_client_for_provider(
                provider, logger, self.prompt_templates,
                retry_policy=retry_policy,
                timeout=config.advanced.requestTimeout,
                exchange_rate=config.advanced.exchangeRate,
                quirks=self.quirks,
            )
            if client:
                fallback_clients.append(client)
                logger.info(f"内容审核兜底模型: {getattr(provider, 'providerId', '')}/{provider.model}")
        if config.batch.fallbackModels and not fallback_clients:
            logger.warning("配置了 fallbackModels 但没有可用的兜底模型（检查 providerId/modelId 与密钥）")
        self.ai_client: Optional[AIClient] = (
            FallbackAIClient(primary, fallback_clients, logger) if primary and fallback_clients else primary
        )
        self.formatter = ResultFormatter(logger)
        self._start_time: Optional[float] = None
        self._temp_dir: Optional[str] = None

    @property
    def model_name(self) -> str:
        """实际使用的提供商的模型名（多提供商时不读顶层空 model）"""
        provider = active_provider(self.config.ai)
        return (getattr(provider, "model", "") if provider else "") or self.config.ai.model

    @property
    def provider_name(self) -> str:
        provider = active_provider(self.config.ai)
        return getattr(provider, "provider", "") if provider else self.config.ai.provider

    def run(self) -> BatchResult:
        """执行批量处理"""
        self._start_time = time.time()
        self._temp_dir = tempfile.mkdtemp(prefix="fastreader_")
        log_file = self._init_progress_log()

        try:
            print("\n" + "=" * 60)
            print("🚀 fastReader CLI - 批量处理工具 v1.0.0")
            print("=" * 60)

            if self.ai_client is None:
                self.logger.error("AI 客户端初始化失败")
                return BatchResult(
                    failed=1,
                    failed_books=[{"name": "初始化", "error": "AI 客户端初始化失败"}],
                )

            print("\n📂 正在连接 WebDAV...")
            if not self.webdav.connect():
                self.logger.error("WebDAV 连接失败")
                return BatchResult(
                    failed=1,
                    failed_books=[{"name": "初始化", "error": "WebDAV 连接失败"}],
                )

            print("✅ WebDAV 连接成功")
            print(f"   - 服务器: {self.config.webdav.serverUrl}")
            print(f"   - 同步路径: {self.config.webdav.syncPath}")

            print(f"\n📋 扫描文件夹: {self.config.batch.sourcePath}")
            books = self.webdav.list_books(self.config.batch.sourcePath)

            if not books:
                print("\n⚠️  未找到可处理的电子书")
                return BatchResult()

            cached_files = self._load_cached_file_names()
            books, skipped = self.select_books(books, cached_files)

            print(f"\n📚 找到 {len(books)} 本待处理书籍")
            self._print_config_summary()

            # 确认开始（非交互环境如 CI / 管道 / 计划任务不阻塞）
            print("\n" + "-" * 60)
            if self.auto_confirm:
                print("已指定 --yes，自动开始处理")
            elif sys.stdin is not None and sys.stdin.isatty():
                # Windows 上 NUL 设备的 isatty() 也是 True（计划任务/重定向时会误判为交互终端），
                # 所以读到 EOF 也视为「非交互」，而不是让整个批量崩掉
                try:
                    input("按 Enter 开始处理... (Ctrl+C 取消) ")
                except EOFError:
                    print("\n未检测到交互输入，自动开始处理")
            else:
                print("非交互环境，自动开始处理")
            print("-" * 60)

            result = self._process_books(books, log_file, cached_files)
            if skipped > 0:
                result.skipped += skipped

            self._generate_report(result)
            return result

        except KeyboardInterrupt:
            print("\n⚠️  用户中断处理")
            return BatchResult(interrupted=True)
        except Exception as e:
            self.logger.error(f"批量处理异常: {e}", exc_info=True)
            return BatchResult(
                failed=1, failed_books=[{"name": "未知", "error": str(e)}]
            )
        finally:
            if self._temp_dir and os.path.exists(self._temp_dir):
                shutil.rmtree(self._temp_dir, ignore_errors=True)
            self.webdav.disconnect()

    def _init_progress_log(self) -> str:
        return batch_report.init_progress_log(self.config)

    def _log_progress(self, log_file: str, message: str):
        batch_report.log_progress(log_file, message)

    def select_books(self, books: list, cached_files: set) -> tuple[list, int]:
        """按配置挑选并排序待处理书目：指定书目 → 跳过已处理 → 排序 → 数量上限。

        返回 (待处理书目, 因已处理而跳过的数量)。纯函数（除打印外），便于测试。
        """
        batch = self.config.batch
        if batch.include:
            wanted = set(batch.include)
            books = [b for b in books if b.name in wanted]
            print(f"   🎯 只处理指定书目: {len(books)}/{len(wanted)} 本")

        skipped = 0
        if batch.skipProcessed and cached_files:
            original_count = len(books)
            books = [book for book in books if book.cache_file_name not in cached_files]
            skipped = original_count - len(books)
            if skipped > 0:
                print(f"   ⏭️  已过滤已处理文件: {skipped} 本")

        if batch.order == "random":
            books = list(books)
            random.shuffle(books)
            print("🎲 处理顺序: 随机")
        elif batch.order == "smallest-first":
            books = sorted(books, key=lambda b: (b.size or 0, b.name))
            print("📏 处理顺序: 小书优先")
        else:
            books = sorted(books, key=lambda b: b.name)
            print("📄 处理顺序: 顺序")

        if batch.maxFiles > 0:
            books = books[: batch.maxFiles]
            print(f"📊 限制处理数量: {len(books)}")

        return books, skipped

    def _load_cached_file_names(self) -> set[str]:
        """加载云端缓存文件名集合（{sanitizedName}-完整摘要.md）"""
        if not self.config.batch.skipProcessed:
            return set()

        try:
            cached_files = self.webdav.list_cache_files()
        except WebDAVProbeError as e:
            raise WebDAVProbeError(
                f"云端缓存探测失败，已中止以免重复处理: {e}"
            ) from e
        if cached_files:
            print(f"☁️  已获取缓存列表: {len(cached_files)} 项")
        return cached_files

    def _print_config_summary(self):
        batch_report.print_config_summary(
            self.config, self.provider_name, self.model_name, self.prompt_templates.version)

    def _process_books(
        self, books: list[BookFile], log_file: str, cached_files: set[str]
    ) -> BatchResult:
        """处理书籍列表"""
        result = BatchResult(total=len(books))

        for i, book in enumerate(books):
            tag = f"[{i + 1}/{len(books)}]"
            self._log_progress(log_file, f"开始处理 {tag}: {book.name}")
            book_start_time = time.time()

            print(f"\n{'=' * 60}")
            print(f"[{i + 1:02d}/{len(books)}] 📖 开始处理: {book.name}")
            print(f"{'=' * 60}")

            usage = RunUsage()
            try:
                book_result = self._process_single_book(book, cached_files, usage)
            except KeyboardInterrupt:
                # 章节线程池已退出，在途响应都已计量。先结算当前书，再停止队列。
                result.interrupted = True
                book_result = ProcessingResult(success=False, book_name=book.name, error="用户中断处理",
                                               **usage.totals(self.ai_client))
            except Exception as e:
                book_result = ProcessingResult(success=False, book_name=book.name, error=f"处理异常: {e}")

            book_time = time.time() - book_start_time
            preflight_skip = (book_result.metadata or {}).get("preflight_skip") if book_result.success else None
            if preflight_skip:
                result.skipped += 1
                result.skipped_books.append({"name": book.name, "reason": preflight_skip})
                self._log_progress(log_file, f"跳过 {tag}: {book.name} - 提取预检未通过：{preflight_skip}")
                continue

            result.add_usage(book_result)
            if book_result.success:
                result.success += 1

                print(f"\n✅ 处理完成: {book.name}")
                print(f"   ⏱️  耗时: {self._format_time(book_time)}")
                self._log_progress(
                    log_file,
                    f"完成 {tag}: {book.name} - 成功 - 耗时 {book_time:.1f}s - 费用 ${book_result.cost_usd:.5f}",
                )
            else:
                result.failed += 1
                result.failed_books.append({"name": book.name, "error": book_result.error})
                print(f"\n❌ 处理失败: {book.name}")
                print(f"   错误: {book_result.error}")
                self._log_progress(log_file, f"失败 {tag}: {book.name} - {book_result.error}")
                self.logger.write_error(book.name, str(book_result.error))
            print(f"   📊 {batch_report.usage_line(book_result)}")
            print(f"   💰 本轮费用: ${book_result.cost_usd:.5f} / ¥{book_result.cost_cny:.5f}")
            if result.interrupted:
                break

        result.processing_time = time.time() - (self._start_time or 0)
        return result

    # ---- 单本书 ----

    def _checkpoint_for(self, book: BookFile) -> ChapterCheckpoint:
        """断点按书 + 模型 + prompt 版本 + 类型 + 语言隔离"""
        return ChapterCheckpoint.for_book(
            self.config.output.localDir, book.sanitized_name,
            model=self.model_name, prompt_version=self.prompt_templates.version,
            book_type=self.config.processing.bookType,
            language=self.config.processing.outputLanguage,
            restart=self.checkpoint_policy == "restart",
        )

    def _summarize_chapters(
        self, book: BookFile, chapters: list[Chapter], checkpoint: Optional[ChapterCheckpoint] = None,
        usage: Optional[RunUsage] = None,
    ) -> tuple[list[ChapterOutcome], ChapterCheckpoint]:
        """章节级并发总结"""
        assert self.ai_client is not None
        if checkpoint is None:
            checkpoint = self._checkpoint_for(book)
        outcomes = summarize_chapters(
            self.ai_client, checkpoint, chapters,
            self.config.processing.bookType, self.config.processing.outputLanguage,
            self.config.batch.concurrency, usage=usage, prompts=self.prompt_templates,
            policy=self.checkpoint_policy, warn=self.logger.warning,
        )
        return outcomes, checkpoint

    def _process_single_book(
        self, book: BookFile, cached_files: set[str], usage: Optional[RunUsage] = None,
    ) -> ProcessingResult:
        """处理单本书"""
        start_time = time.time()
        usage = usage or RunUsage()

        def fail(error: str) -> ProcessingResult:
            return ProcessingResult(success=False, book_name=book.name, error=error,
                                    **usage.totals(self.ai_client),
                                    processing_time=time.time() - start_time)

        # 1. 下载
        if hasattr(self.ai_client, "reset_usage"):
            self.ai_client.reset_usage()  # 兜底用量按书统计
        print(f"\n📥 正在下载: {book.name}...")
        local_path = self._download_book(book)
        if not local_path:
            return fail("下载书籍失败")

        try:
            # 2. 提取章节
            print("📖 正在提取章节...")
            mode = self.config.processing.chapterDetectionMode
            checkpoint = self._checkpoint_for(book)
            proc = self.config.processing
            legacy_split = mode == "epub-toc" and checkpoint.legacy_split
            if legacy_split:
                msg = f"沿用旧切章以复用 {checkpoint.entry_count()} 章断点: {book.name}"
                print(f"   ♻️  {msg}")
                self.logger.warning(msg)
            try:
                extractor = ChapterExtractorFactory.create(
                    local_path, mode, proc.epubTocDepth, toc_restructure=proc.epubTocRestructure,
                    skip_non_essential=proc.skipNonEssentialChapters, legacy_split=legacy_split)
                book_content = extractor.extract(local_path)
            except Exception as e:
                return fail(f"章节提取失败: {e}")
            for warning in extractor.warnings:
                self.logger.warning(warning)

            chapters = book_content.chapters
            total_chars = sum(len(ch.content) for ch in chapters)
            print(f"   ✅ 提取到 {len(chapters)} 个章节，总字符数 {total_chars:,}")
            if not chapters:
                return fail("未提取到任何章节")

            # 3. 云端已有缓存
            if book.cache_file_name in cached_files:
                print("\n⏭️  发现缓存，跳过处理")
                return ProcessingResult(success=True, book_name=book.name,
                                        processing_time=time.time() - start_time)

            # 3.5 提取预检（只判断，不改章节文本，也不删章：断点按章节下标记账）；整书阻断则跳过，原因进批量报告
            report = self._run_preflight(book.name, chapters)
            if report is not None:
                reason = block_reason(report)
                if reason:
                    print(f"\n⏭️  提取预检未通过，跳过: {reason}")
                    return ProcessingResult(success=True, book_name=book.name, metadata={"preflight_skip": reason},
                                            processing_time=time.time() - start_time)
                if report.findings:
                    print(f"   ⚠️  预检提示: {summary_line(report)}")

            # 4. 章节摘要
            print(f"\n🤖 正在调用 AI 处理（并发 {self.config.batch.concurrency}）...")
            outcomes, checkpoint = self._summarize_chapters(book, chapters, checkpoint, usage)
            failed = sum(1 for o in outcomes if o.status == "failed")
            skipped = sum(1 for o in outcomes if o.status == "skipped")

            if failed / len(outcomes) > FAILED_CHAPTER_RATIO_LIMIT:
                return fail(
                    f"章节失败 {failed}/{len(outcomes)}，超过 {int(FAILED_CHAPTER_RATIO_LIMIT * 100)}%，"
                    "未生成/上传结果（已完成章节已落盘，重跑可续）"
                )

            # 5. 后处理只喂成功章节
            assert self.ai_client is not None
            post = post_process(self.ai_client, outcomes, book_content.title,
                                self.config.processing.outputLanguage, usage)
            connections, overall = post.connections, post.overall

            # 6. 费用（含关联/全书 token）
            totals = usage.totals(self.ai_client)

            # 7. 生成产物（与前端统一格式一致）
            chapter_rows = [(o.title, o.summary) for o in outcomes]
            used_models = getattr(self.ai_client, "used_models", [])
            model_label = self.model_name + ("".join(f" + {m}" for m in used_models) if used_models else "")
            metadata = build_metadata(
                file_name=book.name,
                model=model_label,
                chapter_detection_mode=mode,
                epub_toc_depth=self.config.processing.epubTocDepth if mode == "epub-toc" else None,
                selected_chapters=list(range(1, len(outcomes) + 1)),
                chapter_count=len(chapters),
                original_char_count=total_chars,
                processed_char_count=sum(len(s) for _, s in chapter_rows) + len(connections) + len(overall),
                input_tokens=usage.input_tokens,
                output_tokens=usage.output_tokens,
                cost_usd=totals["cost_usd"],
                cost_cny=totals["cost_cny"],
                skipped_chapters=skipped,
                is_partial=(failed + skipped) > 0,
            )
            author = book_content.author if book_content.author != "Unknown Author" else ""
            content = self.formatter.format_summary(
                book_content.title, author, chapter_rows, connections, overall,
                metadata, self.config.advanced.exchangeRate,
            )

            print("\n💾 正在保存结果...")
            local_dir = self.config.output.localDir
            if local_dir:
                local_file = self.formatter.save_to_file(content, local_dir, book.cache_file_name)
                print(f"   💾 已保存到本地: {local_file}")
                self.formatter.save_to_file(
                    self.formatter.format_json(metadata), local_dir, f"{book.sanitized_name}.meta.json")

            if self.config.output.syncToWebDAV:
                remote = self.webdav.cache_path_for(book)
                if not self.webdav.upload_file(remote, content):
                    return fail(f"WebDAV 上传失败: {remote}（本地结果已保存）")
                print(f"   ☁️  已同步到 WebDAV: {remote}")

            checkpoint.clear()
            if failed:
                print(f"   ⚠️  部分章节失败: {failed}/{len(outcomes)}（isPartial: true）")

            return ProcessingResult(
                success=True,
                book_name=book.name,
                metadata=metadata,
                content=content,
                **totals,
                processing_time=time.time() - start_time,
            )
        except Exception as e:
            return fail(f"处理异常: {e}")
        finally:
            try:
                os.remove(local_path)
            except OSError:
                pass

    def _download_book(self, book: BookFile) -> Optional[str]:
        """下载书籍到临时目录"""
        try:
            if not self._temp_dir:
                raise RuntimeError("临时目录未初始化")
            local_path = os.path.join(self._temp_dir, book.name)
            if self.webdav.download_file(book.path, local_path):
                return local_path
            return None
        except Exception as e:
            self.logger.error(f"下载书籍失败: {e}")
            return None

    def _generate_report(self, result: BatchResult):
        report_file = batch_report.generate_report(self.config, result, self.provider_name, self.model_name)
        if result.skipped_books:
            # 预检跳过的书：书名 + 原因两列（原报告生成函数只写失败列表，这里追加一节）
            lines = ["\n## 预检跳过列表\n", "| 书名 | 原因 |", "| --- | --- |"]
            lines += [f"| {b['name']} | {b['reason']} |" for b in result.skipped_books]
            with open(report_file, "a", encoding="utf-8") as f:
                f.write("\n".join(lines) + "\n")
            print("\n⏭️  预检跳过:")
            for b in result.skipped_books:
                print(f"   - {b['name']}: {b['reason']}")

    def _run_preflight(self, book_name: str, chapters: list[Chapter]):
        """预检；本身出错只记日志并返回 None（照原流程继续），绝不挡路"""
        try:
            return run_preflight(
                [{"title": c.title, "content": c.content} for c in chapters], format_of(book_name)
            )
        except Exception as e:
            self.logger.warning(f"提取预检未完成: {e}")
            return None

    def preflight_queue(self, books: list[BookFile]) -> list[tuple[BookFile, str]]:
        """--dry-run：逐本下载并提取，输出预检结论。不调模型、不写 output/（临时文件用完即删）"""
        self._temp_dir = tempfile.mkdtemp(prefix="fastreader_preflight_")
        rows: list[tuple[BookFile, str]] = []
        proc = self.config.processing
        try:
            for i, book in enumerate(books, 1):
                local_path = self._download_book(book)
                if not local_path:
                    line = "下载失败"
                else:
                    try:
                        extractor = ChapterExtractorFactory.create(
                            local_path, proc.chapterDetectionMode, proc.epubTocDepth,
                            toc_restructure=proc.epubTocRestructure,
                            skip_non_essential=proc.skipNonEssentialChapters)
                        chapters = extractor.extract(local_path).chapters
                        report = self._run_preflight(book.name, chapters)
                        line = "预检未完成" if report is None else (
                            "未提取到任何章节" if not chapters else summary_line(report))
                    except Exception as e:
                        line = f"提取失败: {e}"
                    finally:
                        try:
                            os.remove(local_path)
                        except OSError:
                            pass
                print(f"   {i:3d}/{len(books)}  {book.name}  →  {line}")
                rows.append((book, line))
            return rows
        finally:
            shutil.rmtree(self._temp_dir, ignore_errors=True)
            self._temp_dir = None

    def _format_time(self, seconds: float) -> str:
        return batch_report.format_time(seconds)
