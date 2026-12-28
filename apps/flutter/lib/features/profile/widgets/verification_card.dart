import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../profile_models.dart';
import '../profile_provider.dart';

typedef TakeSelfie = Future<XFile?> Function();

final takeSelfieProvider = Provider<TakeSelfie>(
  (ref) => () => ImagePicker().pickImage(
        source: ImageSource.camera,
        preferredCameraDevice: CameraDevice.front,
        maxWidth: 1600,
        maxHeight: 1600,
        imageQuality: 85,
      ),
);

/// Leads to the verified badge: a selfie that someone compares with the photos.
class VerificationCard extends ConsumerStatefulWidget {
  const VerificationCard({super.key, required this.status});

  final Verification status;

  @override
  ConsumerState<VerificationCard> createState() => _VerificationCardState();
}

class _VerificationCardState extends ConsumerState<VerificationCard> {
  bool _sending = false;

  Future<void> _start() async {
    final ready = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Take a selfie'),
        content: const Text(
          'Look straight at the camera in good light, without sunglasses or a hat. '
          'Our team compares it with your photos. Nobody else sees it, and we '
          'delete it once we have decided.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Not now')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Open camera')),
        ],
      ),
    );
    if (ready != true || !mounted) return;
    try {
      final selfie = await ref.read(takeSelfieProvider)();
      if (selfie == null || !mounted) return;
      setState(() => _sending = true);
      await ref.read(profileProvider.notifier).sendSelfie(await selfie.readAsBytes());
    } catch (err) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(getApiErrorMessage(err, 'Could not send your selfie'))),
      );
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final (title, text) = switch (widget.status) {
      Verification.pending => (
          "We're checking your selfie",
          'The badge appears here once someone on our team has looked at it.',
        ),
      Verification.rejected => (
          "We couldn't verify you",
          'Your selfie did not clearly match your photos. Try again in good light.',
        ),
      _ => ('Show that you are you', 'A quick selfie gets you the verified badge.'),
    };
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(bottom: AppSpacing.xl),
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadius.lg),
        border: AppShadows.edge,
        boxShadow: AppShadows.soft,
      ),
      child: Row(
        children: [
          Icon(
            widget.status == Verification.pending ? Icons.hourglass_top : Icons.verified_outlined,
            color: AppColors.primaryAccent,
          ),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: AppTypography.bodyMedium),
                Text(text, style: AppTypography.caption),
              ],
            ),
          ),
          if (widget.status != Verification.pending) ...[
            const SizedBox(width: AppSpacing.md),
            FilledButton(
              onPressed: _sending ? null : _start,
              child: Text(_sending ? 'Sending…' : 'Verify'),
            ),
          ],
        ],
      ),
    );
  }
}
