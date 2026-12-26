from django.db import migrations, models

from core.cities import infer_city_id_silent


def backfill_hospital_city_ids(apps, schema_editor):
    """Populate Hospital.city_id only where blank, leaving all other fields untouched."""
    hospital_model = apps.get_model('core', 'Hospital')
    for hospital in hospital_model.objects.filter(city_id='').iterator():
        inferred = infer_city_id_silent(hospital.city)
        if inferred:
            hospital.city_id = inferred
            hospital.save(update_fields=['city_id'])


class Migration(migrations.Migration):

    dependencies = [
        ('core', '0013_staffinvitation_email_verification_attempts_and_more'),
    ]

    operations = [
        migrations.AddField(
            model_name='hospital',
            name='city_id',
            field=models.CharField(
                blank=True,
                db_index=True,
                default='',
                max_length=64,
            ),
        ),
        migrations.RunPython(
            backfill_hospital_city_ids,
            reverse_code=migrations.RunPython.noop,
        ),
    ]
