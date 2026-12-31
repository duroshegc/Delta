import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/primary_button.dart';
import '../../discovery/discovery_provider.dart';
import '../safety_api.dart';

class ReportUserScreen extends ConsumerStatefulWidget {
  const ReportUserScreen({
    super.key,
    required this.userId,
    this.matchId,
    this.liveSessionId,
    this.fromDeck = false,
  });

  final String userId;
  final String? matchId;

  /// Set when they met on a call.
  final String? liveSessionId;

  /// They were on a card in Discover.
  final bool fromDeck;

  @override
  ConsumerState<ReportUserScreen> createState() => _ReportUserScreenState();
}

class _ReportUserScreenState extends ConsumerState<ReportUserScreen> {
  static const _reasons = [
    ('inappropriate_content', 'Inappropriate photos or behaviour'),
    ('harassment', 'Harassment or hateful language'),
    ('scam', 'Spam or scam'),
    ('underage', 'Underage user'),
    ('fake_profile', 'Fake profile'),
    ('other', 'Other'),
  ];

  final _detailsCtrl = TextEditingController();
  (String, String)? _selected;
  bool _submitting = false;

  @override
  void dispose() {
    _detailsCtrl.dispose();
    super.dispose();
  }

  void _leave() {
    // Without whoever was just blocked.
    if (widget.fromDeck) ref.read(discoveryProvider.notifier).load();
    context.go(widget.fromDeck
        ? '/discover'
        : widget.liveSessionId == null
            ? '/matches'
            : '/live');
  }

  Future<void> _submit() async {
    final reason = _selected;
    if (reason == null) return;
    setState(() => _submitting = true);
    try {
      await ref.read(safetyApiProvider).submitReport(
            reportedUserId: widget.userId,
            category: reason.$1,
            description: _detailsCtrl.text.trim().isEmpty ? reason.$2 : _detailsCtrl.text.trim(),
            conversationId: widget.matchId,
            liveSessionId: widget.liveSessionId,
          );
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Report submitted'),
          content: const Text(
            'Our safety team will review within 24 hours. You can also block this user.',
          ),
          actions: [
            TextButton(
              onPressed: () async {
                Navigator.pop(ctx);
                try {
                  await ref.read(safetyApiProvider).blockUser(widget.userId, reason: reason.$2);
                } catch (err) {
                  if (mounted) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(content: Text(getApiErrorMessage(err, 'Could not block this user'))),
                    );
                  }
                  return;
                }
                if (mounted) _leave();
              },
              child: Text('Block & exit', style: TextStyle(color: AppColors.danger)),
            ),
            TextButton(
              onPressed: () {
                Navigator.pop(ctx);
                if (mounted) _leave();
              },
              child: const Text('Done'),
            ),
          ],
        ),
      );
    } catch (err) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(getApiErrorMessage(err, 'Could not submit report'))),
      );
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Report')),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(AppSpacing.xl),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Report user', style: AppTypography.h1),
            const SizedBox(height: AppSpacing.sm),
            Text(
              "Reports are confidential. We'll review and may remove the account if our guidelines are violated.",
              style: AppTypography.body.copyWith(color: AppColors.textSecondary),
            ),
            const SizedBox(height: AppSpacing.xl),
            Text('What happened?', style: AppTypography.h3),
            const SizedBox(height: AppSpacing.sm),
            ..._reasons.map((r) {
              final selected = _selected?.$1 == r.$1;
              return Padding(
                padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                child: InkWell(
                  onTap: () => setState(() => _selected = r),
                  borderRadius: BorderRadius.circular(AppRadius.md),
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: AppSpacing.lg,
                      vertical: AppSpacing.md,
                    ),
                    decoration: BoxDecoration(
                      color: selected ? AppColors.primaryGlow : AppColors.surface,
                      borderRadius: BorderRadius.circular(AppRadius.md),
                      border: Border.all(
                        color: selected ? AppColors.primary : AppColors.surface3,
                      ),
                    ),
                    child: Row(
                      children: [
                        Expanded(
                          child: Text(
                            r.$2,
                            style: AppTypography.body.copyWith(
                              color: selected ? AppColors.primaryDim : AppColors.textPrimary,
                            ),
                          ),
                        ),
                        if (selected)
                          Icon(Icons.check, color: AppColors.primaryAccent, size: 18),
                      ],
                    ),
                  ),
                ),
              );
            }),
            const SizedBox(height: AppSpacing.lg),
            Text('Anything else we should know? (optional)', style: AppTypography.h3),
            const SizedBox(height: AppSpacing.sm),
            TextField(
              controller: _detailsCtrl,
              maxLines: 5,
              style: AppTypography.body,
              decoration: InputDecoration(
                hintText: 'Add anything that helps us investigate.',
                hintStyle: AppTypography.body.copyWith(color: AppColors.textMuted),
                filled: true,
                fillColor: AppColors.surface,
                enabledBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(AppRadius.md),
                  borderSide: BorderSide(color: AppColors.surface3),
                ),
                focusedBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(AppRadius.md),
                  borderSide: BorderSide(color: AppColors.primary),
                ),
              ),
            ),
            const SizedBox(height: AppSpacing.xl),
            PrimaryButton(
              title: 'Submit report',
              onPressed: _submit,
              loading: _submitting,
              disabled: _selected == null,
            ),
          ],
        ),
      ),
    );
  }
}
