"""Operator-only onboarding for individual simulation accounts. Never accepts a password argument."""
import re
import sys
from getpass import getpass

from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.core.management.base import BaseCommand, CommandError
from django.db import IntegrityError, transaction

from core.models import AuditEvent, StaffProfile
from core.portfolio import active_sites, practice_enabled
from core.services import record_audit_event


class Command(BaseCommand):
    help = 'Create or disable one named practice nurse or doctor. Existing logins are never reassigned.'

    def add_arguments(self, parser):
        parser.add_argument('operation', choices=['create', 'disable'])
        parser.add_argument('hospital')
        parser.add_argument('username')
        parser.add_argument('--role', choices=['nurse', 'doctor'])

    def handle(self, *args, **options):
        name = options['username']
        if not practice_enabled() or not re.fullmatch(r'team_[a-z0-9_]{3,35}', name):
            raise CommandError('Use a practice database and a unique team_ alias with 3–35 lowercase letters, digits or underscores.')
        hospital = active_sites().filter(code=options['hospital'], practice_opd_desks__isnull=False).first()
        if not hospital:
            raise CommandError('Unknown practice hospital.')
        create = options['operation'] == 'create'
        users = get_user_model().objects
        if create:
            if not options['role'] or users.filter(username__iexact=name).exists():
                raise CommandError('Choose an unused alias and specify --role nurse or doctor.')
            role = {'nurse': 'TRIAGE_NURSE', 'doctor': 'DOCTOR'}[options['role']]
            if not sys.stdin.isatty():
                raise CommandError('A private interactive terminal is required.')
            password = getpass('New practice password (24+ characters): ')
            if len(password) < 24 or len(set(password)) < 10 or password != getpass('Repeat password: '):
                raise CommandError('Use a matching, unique random password of at least 24 characters.')
            try:
                validate_password(password, get_user_model()(username=name))
            except ValidationError as exc:
                raise CommandError('Choose a stronger practice password.') from exc
        try:
            with transaction.atomic():
                if create:
                    user = users.create_user(username=name, password=password)
                    StaffProfile.objects.create(user=user, hospital=hospital, role=role)
                else:
                    user = users.select_for_update(of=('self',)).filter(
                        username=name, is_active=True, is_staff=False, is_superuser=False,
                        staff_profile__hospital=hospital, staff_profile__role__in=['TRIAGE_NURSE', 'DOCTOR'],
                        public_profile__isnull=True,
                    ).first()
                    if not user:
                        raise CommandError('Active team account not found at this hospital.')
                    user.is_active = False
                    user.set_unusable_password()
                    user.save(update_fields=['is_active', 'password'])
                record_audit_event(
                    action=AuditEvent.Action.ADMIN_RECORD_CHANGED, outcome=AuditEvent.Outcome.SUCCESS,
                    hospital=hospital, actor_role='OPERATOR', target_type='PRACTICE_STAFF',
                    target_id=str(user.pk), reason_code='STAFF_CREATED' if create else 'STAFF_DISABLED',
                    metadata={'role': user.staff_profile.role},
                )
        except IntegrityError as exc:
            raise CommandError('Unable to save. Check the assignment and alias.') from exc
        self.stdout.write('Practice staff account created.' if create else 'Practice staff account disabled.')
