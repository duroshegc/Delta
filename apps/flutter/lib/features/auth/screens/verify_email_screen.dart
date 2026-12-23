import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/delta_text_field.dart';
import '../../../shared/widgets/primary_button.dart';
import '../../../shared/widgets/screen_backdrop.dart';
import '../auth_provider.dart';

class VerifyEmailScreen extends ConsumerStatefulWidget {
  const VerifyEmailScreen({super.key});

  @override
  ConsumerState<VerifyEmailScreen> createState() => _VerifyEmailScreenState();
}

class _VerifyEmailScreenState extends ConsumerState<VerifyEmailScreen> {
  final _tokenCtrl = TextEditingController();
  bool _submitting = false;
  String? _error;

  @override
  void dispose() {
    _tokenCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    setState(() {
      _error = null;
      _submitting = true;
    });
    try {
      await ref.read(authApiProvider).verifyEmail(_tokenCtrl.text.trim());
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Email verified! You can sign in now.')),
      );
      context.go('/signin');
    } catch (err) {
      if (!mounted) return;
      setState(() => _error = getApiErrorMessage(err));
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      extendBodyBehindAppBar: true,
      appBar: AppBar(title: const Text('Verify email')),
      body: ScreenBackdrop(
        child: Padding(
          padding: const EdgeInsets.all(AppSpacing.xl),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('Verify your email', style: AppTypography.h1),
              const SizedBox(height: AppSpacing.sm),
              Text(
                'Paste the verification token from your inbox.',
                style: AppTypography.body.copyWith(color: AppColors.textSecondary),
              ),
              const SizedBox(height: AppSpacing.xl),
              DeltaTextField(
                controller: _tokenCtrl,
                label: 'Verification token',
                onChanged: (_) => setState(() {}),
              ),
              if (_error != null) ...[
                Text(_error!, style: AppTypography.body.copyWith(color: AppColors.danger)),
                const SizedBox(height: AppSpacing.md),
              ],
              PrimaryButton(
                title: 'Verify email',
                onPressed: _submit,
                loading: _submitting,
                disabled: _tokenCtrl.text.trim().isEmpty,
              ),
            ],
          ),
        ),
      ),
    );
  }
}
