# Firestore scheduled backups and restore drill

**Project:** `el-batal-express-956ae`  
**Database:** `(default)`  
**Current known region:** `us-west4`

This runbook documents the production steps. A repository commit does **not** create or verify a Cloud Firestore backup schedule; the commands below must be run by an operator with the required Google Cloud IAM permissions.

## 1. Inspect before creating

```bash
gcloud config set project el-batal-express-956ae
gcloud firestore backups schedules list --database='(default)'
gcloud firestore backups list --location=us-west4
```

If a daily schedule already exists, inspect it and do not create a duplicate. Firestore supports at most one daily and one weekly schedule per database.

## 2. Create a daily schedule only if none exists

The following example retains daily backups for 14 days:

```bash
gcloud firestore backups schedules create \
  --database='(default)' \
  --recurrence=daily \
  --retention=14d
```

Backups require the Blaze plan. Backup storage and restore operations incur charges; review current pricing and the expected data size before enabling the schedule.

## 3. Verify that backups are being produced

```bash
gcloud firestore backups schedules list --database='(default)'
gcloud firestore backups list --location=us-west4
```

Confirm that a recent backup exists and record its full resource name, snapshot time, and expiration time.

## 4. Restore drill — never overwrite production for a test

Choose a recent backup and restore it into a **new, separate database ID** such as `restore-drill-YYYYMMDD`:

```bash
firebase firestore:databases:restore \
  --backup='projects/el-batal-express-956ae/locations/us-west4/backups/BACKUP_ID' \
  --database='restore-drill-YYYYMMDD' \
  --project=el-batal-express-956ae
```

Wait for the restore operation to complete. Verify representative documents and indexes in the restored database, confirm IAM access is appropriate, and reapply any TTL policies because TTL policies are not included in backups. Record the result and remove the temporary database only after the drill is signed off.

**Do not run an in-place restore or delete the production database as part of a routine drill.**

## 5. Operational evidence to retain

- Backup schedule ID, recurrence and retention.
- Timestamp and resource name of the newest successful backup.
- Restore-drill date, destination database ID, validation outcome and operator.
- Estimated monthly backup-storage and restore cost.

References: [Firebase backup and restore guide](https://firebase.google.com/docs/firestore/backups) and [gcloud backup schedule commands](https://cloud.google.com/sdk/gcloud/reference/firestore/backups/schedules).
