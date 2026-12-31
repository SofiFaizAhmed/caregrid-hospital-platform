from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [('core', '0014_hospital_city_id')]
    operations = [
        migrations.AddField(
            model_name='hospital',
            name='practice_opd_desks',
            field=models.PositiveSmallIntegerField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='staffprofile',
            name='managed_city_id',
            field=models.CharField(blank=True, default='', max_length=64),
        ),
    ]
