from django.core.management.base import BaseCommand, CommandError

from core.models import Hospital, StaffInvitation
from core.services import (
    InvitationServiceError,
    create_staff_invitation,
    mask_email,
)


class Command(BaseCommand):
    help = (
        'Create a single-use, expiring HOSPITAL_ADMIN invitation for an active hospital. '
        'Prints the plaintext invitation code once (only the SHA-256 digest is stored).'
    )

    def add_arguments(self, parser):
        parser.add_argument(
            '--hospital',
            required=True,
            help='Active hospital code (e.g., hosp-001).',
        )
        parser.add_argument(
            '--email',
            required=True,
            help='Intended fictional recipient email address.',
        )
        parser.add_argument(
            '--expires-hours',
            type=int,
            default=48,
            help='Invitation validity in hours (integer between 1 and 168; default 48).',
        )

    def handle(self, *args, **options):
        hospital_code = str(options['hospital'] or '').strip()
        hospital = Hospital.objects.filter(code=hospital_code).first()
        if hospital is None:
            raise CommandError(f"Hospital '{hospital_code}' not found.")
        if not hospital.is_active:
            raise CommandError(
                f"Hospital '{hospital_code}' is inactive and cannot receive invitations."
            )

        try:
            invitation, raw_code = create_staff_invitation(
                hospital=hospital,
                role=StaffInvitation.Role.HOSPITAL_ADMIN,
                intended_email=options['email'],
                expires_hours=options['expires_hours'],
                actor=None,
                allow_hospital_admin=True,
            )
        except InvitationServiceError as exc:
            raise CommandError(str(exc)) from exc

        self.stdout.write(
            self.style.SUCCESS('Created HOSPITAL_ADMIN invitation:')
        )
        self.stdout.write(f'  Invitation ID : {invitation.id}')
        self.stdout.write(f'  Hospital      : {hospital.code}')
        self.stdout.write(f'  Role          : {invitation.role}')
        self.stdout.write(f'  Recipient     : {mask_email(invitation.intended_email)}')
        self.stdout.write(f'  Code Prefix   : {invitation.code_prefix}')
        self.stdout.write(f'  Expires At    : {invitation.expires_at.isoformat()}')
        self.stdout.write(f'  Invitation Code (ONE-TIME): {raw_code}')
        self.stdout.write(
            self.style.WARNING(
                'WARNING: Store this code securely now — it will NOT be shown again. '
                'Only its SHA-256 digest is stored in PostgreSQL.'
            )
        )
