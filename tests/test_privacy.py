"""Exercise privacy checks in isolated repositories with synthetic data only."""

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

CHECKER = Path(__file__).resolve().parents[1] / "scripts/check-privacy.py"


class PrivacyTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.git("init", "-q")
        self.git("config", "user.name", "Synthetic Tester")
        self.git("config", "user.email", "tester@example.com")

    def git(self, *args):
        return subprocess.check_output(
            ["git", "-C", str(self.root), *args], stderr=subprocess.DEVNULL
        )

    def stage(self, name, content):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content.encode() if isinstance(content, str) else content)
        self.git("add", "-f", name)

    def check(self, mode="staged", *, env=None, stdin_text=""):
        return subprocess.run(
            ["python3", str(CHECKER), mode],
            cwd=self.root,
            input=stdin_text,
            text=True,
            capture_output=True,
            check=False,
            env=env,
        )

    def test_clean_synthetic_example(self):
        self.stage("example.txt", "tester@example.com\nSynthetic data only\n")
        self.assertEqual(self.check().returncode, 0)

    def test_private_paths(self):
        for name in (
            ".env.production",
            "forecasting/data/report.json",
            "backup.vault.json",
            "statement.csv",
            "Backups/canary.json",
            "Design/canary.json",
            "Forecasting/Models/canary.json",
            "Forecasting/portfolio.example.csv",
        ):
            with self.subTest(name=name):
                self.stage(name, "synthetic")
                self.assertNotEqual(self.check().returncode, 0)
                self.git("rm", "--cached", name)

    def test_personal_email_and_iban(self):
        for value in (
            "alice" + "@" + "private-mail.test",
            "DE89" + "370400440532013000",
            "de89" + "370400440532013000",
            "De89" + "370400440532013000",
            "rssmra" + "85m01h501z",
            "RssMra" + "85m01h501Z",
        ):
            with self.subTest(value=value):
                self.stage("notes.txt", value)
                result = self.check()
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn(value, result.stderr)

    def test_secret_and_staged_content(self):
        token = "ghp_" + "aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xYzABC"
        self.stage("settings.txt", token)
        (self.root / "settings.txt").write_text("clean working copy")
        result = self.check()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Gitleaks", result.stderr)
        self.assertNotIn(token, result.stderr + result.stdout)

    def test_deleted_personal_data_still_blocks_push(self):
        self.stage("notes.txt", "alice" + "@" + "private-mail.test")
        self.git("commit", "-qm", "Synthetic fixture")
        self.git("rm", "notes.txt")
        self.git("commit", "-qm", "Remove synthetic fixture")
        self.assertNotEqual(self.check("push").returncode, 0)

    def test_binary_and_symlink(self):
        self.stage("screenshot.png", b"\x89PNG\0synthetic")
        self.assertNotEqual(self.check().returncode, 0)
        self.git("rm", "--cached", "screenshot.png")
        (self.root / "link").symlink_to("screenshot.png")
        self.git("add", "link")
        self.assertNotEqual(self.check().returncode, 0)

    def test_symlink_blocks_push(self):
        self.stage("target.txt", "synthetic")
        (self.root / "link").symlink_to("target.txt")
        self.git("add", "link")
        self.git("commit", "-qm", "Add symlink")
        self.git("rm", "link")
        self.git("commit", "-qm", "Remove symlink")
        result = self.check("push")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Symlink, submodule", result.stderr)

    def test_submodule_blocks_staged_and_push(self):
        self.stage("readme.txt", "synthetic")
        self.git(
            "update-index",
            "--add",
            "--cacheinfo",
            "160000,1234567890abcdef1234567890abcdef12345678,vendor/sub",
        )
        staged = self.check("staged")
        self.assertNotEqual(staged.returncode, 0)
        self.assertIn("Symlink, submodule", staged.stderr)

        self.git("commit", "-qm", "Add synthetic gitlink")
        pushed = self.check("push")
        self.assertNotEqual(pushed.returncode, 0)
        self.assertIn("Symlink, submodule", pushed.stderr)

    def test_file_over_5mb_blocks_staged_and_push(self):
        payload = b"a" * 5_000_001
        self.stage("oversized.txt", payload)
        staged = self.check("staged")
        self.assertNotEqual(staged.returncode, 0)
        self.assertIn("File over 5 MB", staged.stderr)

        self.git("commit", "-qm", "Add oversized synthetic file")
        pushed = self.check("push")
        self.assertNotEqual(pushed.returncode, 0)
        self.assertIn("File over 5 MB", pushed.stderr)

    def test_merge_commit_checks_changes(self):
        self.stage("base.txt", "synthetic base\n")
        self.git("commit", "-qm", "Base commit")
        base_branch = self.git("rev-parse", "--abbrev-ref", "HEAD").decode().strip()

        self.git("checkout", "-qb", "feature")
        self.stage("feature.txt", "synthetic feature\n")
        self.git("commit", "-qm", "Feature commit")

        self.git("checkout", "-q", base_branch)
        self.stage("main.txt", "synthetic main\n")
        self.git("commit", "-qm", "Main commit")

        self.git("merge", "-q", "--no-ff", "--no-edit", "feature")
        self.assertEqual(self.check("push").returncode, 0)

        # Introduce a blocked file inside a merge commit resolution.
        self.git("checkout", "-qb", "feature2")
        self.stage("feature2.txt", "synthetic feature 2\n")
        self.git("commit", "-qm", "Feature 2 commit")

        self.git("checkout", "-q", base_branch)
        self.stage("main2.txt", "synthetic main 2\n")
        self.git("commit", "-qm", "Main 2 commit")

        self.git("merge", "-q", "--no-commit", "--no-ff", "feature2")
        self.stage("statement.csv", "date,amount\n2026-01-01,10\n")
        self.git("commit", "-qm", "Merge with blocked file")
        result = self.check("push")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Private or generated file detected", result.stderr)

    def test_duplicate_blob_sha_at_blocked_path(self):
        content = "shared synthetic payload\n"
        self.stage("a_allowed.txt", content)
        self.stage("statement.csv", content)
        self.assertNotEqual(self.check("staged").returncode, 0)

        self.git("commit", "-qm", "Commit duplicate blob at blocked path")
        self.assertNotEqual(self.check("push").returncode, 0)

    def test_duplicate_binary_blob_cannot_bypass_icon_check(self):
        icon_bytes = b"\x89PNG\r\n\x1a\n\x00synthetic"
        self.stage("src-tauri/icons/app.png", icon_bytes)
        self.assertEqual(self.check("staged").returncode, 0)

        # Same blob at a non-icon path sorting after src-tauri/icons/ must still block.
        self.stage("z_copy.png", icon_bytes)
        staged = self.check("staged")
        self.assertNotEqual(staged.returncode, 0)
        self.assertIn("Binary file outside application icons", staged.stderr)

        self.git("commit", "-qm", "Commit binary at icon and non-icon paths")
        pushed = self.check("push")
        self.assertNotEqual(pushed.returncode, 0)
        self.assertIn("Binary file outside application icons", pushed.stderr)

    def test_empty_repo_allows_push(self):
        self.assertEqual(self.check("push").returncode, 0)

    def test_bounded_git_subprocess_count(self):
        for i in range(10):
            self.stage(f"file_{i}.txt", f"synthetic content {i}\n")
            self.git("commit", "-qm", f"Commit {i}")

        real_git = shutil.which("git")
        self.assertIsNotNone(real_git)

        with tempfile.TemporaryDirectory() as wrap_dir:
            wrap_path = Path(wrap_dir)
            log_file = wrap_path / "git_calls.log"
            wrapper = wrap_path / "git"
            wrapper.write_text(
                f'#!/bin/sh\necho "$@" >> "{log_file}"\nexec "{real_git}" "$@"\n'
            )
            wrapper.chmod(0o755)

            env = os.environ.copy()
            env["PATH"] = f"{wrap_path}:{env['PATH']}"

            staged_res = self.check("staged", env=env)
            self.assertEqual(staged_res.returncode, 0, staged_res.stderr)
            staged_calls = log_file.read_text().splitlines()
            self.assertLessEqual(len(staged_calls), 2, staged_calls)

            log_file.unlink()

            push_res = self.check("push", env=env)
            self.assertEqual(push_res.returncode, 0, push_res.stderr)
            push_calls = log_file.read_text().splitlines()
            self.assertLessEqual(len(push_calls), 2, push_calls)


if __name__ == "__main__":
    unittest.main()
