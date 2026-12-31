"""The only anonymous routes are the access form and a minimal liveness probe."""
from django.conf import settings
from django.http import FileResponse, Http404, HttpResponse, JsonResponse
from django.shortcuts import redirect, render
from django.urls import path, re_path
from django.utils.cache import add_never_cache_headers
from django.utils.crypto import constant_time_compare
from django.views.decorators.debug import sensitive_post_parameters
from django.views.decorators.http import require_safe, require_http_methods

from .urls import build_urlpatterns

COOKIE = '__Host-caregrid-preview'
ACCESS_SECONDS = 4 * 60 * 60


class PrivateAccess:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        authorized = request.get_signed_cookie(
            COOKIE, default=None, salt=settings.PREVIEW_KEY, max_age=ACCESS_SECONDS
        ) == 'allowed'
        if request.path_info in ('/access', '/ready') or authorized:
            response = self.get_response(request)
        elif request.path_info.startswith('/api/') or request.method not in ('GET', 'HEAD'):
            response = JsonResponse({'detail': 'Reopen /access to enter this private preview.'}, status=403)
        else:
            response = redirect('/access')
        add_never_cache_headers(response)
        response['X-Robots-Tag'] = 'noindex, nofollow'
        return response


@sensitive_post_parameters('key')
@require_http_methods(['GET', 'POST'])
def access(request):
    if request.method == 'POST':
        if constant_time_compare(request.POST.get('key', ''), settings.PREVIEW_KEY):
            response = redirect('/login')
            response.set_signed_cookie(COOKIE, 'allowed', salt=settings.PREVIEW_KEY,
                                       secure=True, httponly=True, samesite='Lax')
            return response
        return render(request, 'private_access.html', {'failed': True}, status=403)
    return render(request, 'private_access.html')


@require_safe
def ready(request):
    return HttpResponse(status=200)


@require_safe
def frontend(request, asset='index.html'):
    # Only serve Vite output matched by the explicit routes below.
    file = settings.PREVIEW_DIST / asset
    if not file.is_file():
        raise Http404
    return FileResponse(file.open('rb'))


urlpatterns = [
    path('ready', ready),
    path('access', access),
    *build_urlpatterns(enable_admin=False),
    re_path(r'^(?:login|signup|home|hospitals|dashboard)?/?$', frontend),
    re_path(r'^(?P<asset>(?:brand|assets)/[\w.-]+\.(?:js|css|svg|png|woff2)|favicon\.svg)$', frontend),
]
