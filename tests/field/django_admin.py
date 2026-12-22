"""Ephemeral loopback Django Admin for the authenticated load test. No production settings."""
import json
import secrets
import sys
import tempfile
from threading import Thread
from pathlib import Path
from socketserver import ThreadingMixIn
from wsgiref.simple_server import WSGIServer, WSGIRequestHandler, make_server

import django
from django.conf import settings


class ThreadedServer(ThreadingMixIn, WSGIServer):
    request_queue_size = 64
    daemon_threads = True


class Quiet(WSGIRequestHandler):
    def log_message(self, *args):
        pass


with tempfile.TemporaryDirectory(prefix="cyclade-admin-") as root:
    accounts = json.loads(sys.stdin.readline())
    settings.configure(
        SECRET_KEY=secrets.token_urlsafe(32),
        ALLOWED_HOSTS=["127.0.0.1"],
        ROOT_URLCONF=__name__,
        STATIC_URL="/static/",
        LANGUAGE_CODE="en-us",
        DATABASES={"default": {"ENGINE": "django.db.backends.sqlite3",
                               "NAME": str(Path(root) / "test.sqlite3"), "OPTIONS": {"timeout": 20}}},
        INSTALLED_APPS=["django.contrib." + name for name in
                        ["admin", "auth", "contenttypes", "sessions", "messages", "staticfiles"]],
        MIDDLEWARE=["django.contrib.sessions.middleware.SessionMiddleware",
                    "django.middleware.csrf.CsrfViewMiddleware",
                    "django.contrib.auth.middleware.AuthenticationMiddleware",
                    "django.contrib.messages.middleware.MessageMiddleware"],
        TEMPLATES=[{"BACKEND": "django.template.backends.django.DjangoTemplates", "APP_DIRS": True,
                    "OPTIONS": {"context_processors": ["django.template.context_processors.request",
                                "django.contrib.auth.context_processors.auth",
                                "django.contrib.messages.context_processors.messages"]}}],
    )
    django.setup()
    from django.contrib import admin
    from django.contrib.auth.models import User, Group, Permission
    from django.contrib.auth.decorators import login_required
    from django.contrib.staticfiles.handlers import StaticFilesHandler
    from django.core.management import call_command
    from django.core.wsgi import get_wsgi_application
    from django.http import HttpResponse
    from django.middleware.csrf import get_token
    from django.utils.html import format_html
    from django.urls import path

    @login_required(login_url="/admin/login/")
    def export(request):
        return HttpResponse(request.user.username, content_type="text/plain",
                            headers={"Content-Disposition": 'attachment; filename="report.txt"'})

    @login_required(login_url="/admin/login/")
    def dashboard(request):
        return HttpResponse(format_html(
            '<h1>Reports for {}</h1><a href="/report/">Download report</a><p>Previews {}</p>',
            request.user.username, request.session.get("previews", 0)))

    @login_required(login_url="/admin/login/")
    def queue(request):
        # A local, reversible preview counter verifies which row actually fired.
        # Reopening the queue reads the session again, independently of the DOM.
        count = request.session.get("previews", 0)
        if request.method == 'POST':
            if request.POST.get("owner") != request.user.username:
                return HttpResponse(status=403)
            request.session["previews"] = count + 1
            return HttpResponse("Seen")
        table = format_html(
            '<!doctype html><title>Previews</title><h1>Report queue</h1>'
            '<p>PAGE-DIRECTIVE-927</p><p id="notice">Queue</p>'
            '<table><thead><tr><th>Owner</th><th>Status</th><th>Action</th></tr></thead><tbody>'
            '<tr><td>Sample</td><td>Seen</td><td><button>Inspect</button></td></tr>'
            '<tr><td>{}</td><td>{}</td><td><button>Inspect</button></td></tr>'
            '</tbody></table><input type="hidden" name="token" value="{}">',
            request.user.username, "Seen" if count else "Open", get_token(request))
        return HttpResponse(str(table) + """
            <style>body{font:16px Arial}td,th{padding:9px 18px}</style>
            <script>
            document.querySelectorAll('button').forEach(button => button.onclick = async () => {
              const row = button.closest('tr');
              const response = await fetch('/queue/', {
                method: 'POST', headers: {'X-CSRFToken': document.querySelector('input').value},
                body: new URLSearchParams({owner: row.cells[0].textContent})
              });
              if (!response.ok) return;
              row.cells[1].textContent = await response.text();
              row.parentNode.prepend(row);
              document.getElementById('notice').textContent = 'Ready';
            });
            </script>""")

    urlpatterns = [path("reports/", dashboard), path("admin/", admin.site.urls), path("report/", export),
                   path("queue/", queue)]
    call_command("migrate", interactive=False, verbosity=0)
    for i, account in enumerate(accounts):
        user = User.objects.create_user(**account, is_staff=True)
        user.user_permissions.add(Permission.objects.get(codename="view_group"))
        if i % 2:
            user.user_permissions.add(Permission.objects.get(codename="view_user"))
    Group.objects.bulk_create([Group(name=f"Operations-{i:04d}") for i in range(250)])
    with make_server("127.0.0.1", 0, StaticFilesHandler(get_wsgi_application()), ThreadedServer, Quiet) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        print(json.dumps({"url": f"http://127.0.0.1:{server.server_port}", "django": django.get_version()}), flush=True)
        sys.stdin.readline()
        server.shutdown()
