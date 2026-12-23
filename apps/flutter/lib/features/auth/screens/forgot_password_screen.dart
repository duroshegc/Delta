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

class ForgotPasswordScreen extends ConsumerStatefulWidget {
  const ForgotPasswordScreen({super.key});

  @override
  ConsumerState<ForgotPasswordScreen> createState() => _ForgotPasswordScreenState();
}

class _ForgotPasswordScreenState extends ConsumerState<ForgotPasswordScreen> {
  final _emailCtrl = TextEditingController();
  final _tokenCtrl = TextEditingController();
  final _passwordCtrl = TextEditingController();

  bool _sent = false;
  bool _submitting = false;
  String? _error;
  String? _message;

  @override
  void dispose() {
    _emailCtrl.dispose();
    _tokenCtrl.dispose();
    _passwordCtrl.dispose();
    super.dispose();
  }

  Future<void> _requestReset() async {
    setState(() {
      _error = null;
      _submitting = true;
    });
    try {
      final msg = await ref
          .read(authApiProvider)
          .requestPasswordReset(_emailCtrl.text.trim().toLowerCase());
      if (!mounted) return;
      setState(() {
        _sent = true;
        _message = msg;
      });
    } catch (err) {
      if (!mounted) return;
      setState(() => _error = getApiErrorMessage(err));
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  Future<void> _confirmReset() async {
    setState(() {
      _error = null;
      _submitting = true;
    });
    try {
      await ref.read(authApiProvider).resetPassword(
            _tokenCtrl.text.trim(),
            _passwordCtrl.text,
          );
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Password updated. Sign in with your new password.')),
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
      appBar: AppBar(title: const Text('Reset password')),
      body: ScreenBackdrop(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(AppSpacing.xl),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('Reset your password', style: AppTypography.h1),
              const SizedBox(height: AppSpacing.sm),
              Text(
                'Enter the email on your account. We send a reset token if it exists.',
                style: AppTypography.body.copyWith(color: AppColors.textSecondary),
              ),
              const SizedBox(height: AppSpacing.xl),
              DeltaTextField(
                controller: _emailCtrl,
                label: 'Email',
                placeholder: 'you@example.com',
                keyboardType: TextInputType.emailAddress,
                onChanged: (_) => setState(() {}),
              ),
              if (_sent) ...[
                DeltaTextField(
                  controller: _tokenCtrl,
                  label: 'Reset token',
                  onChanged: (_) => setState(() {}),
                ),
                DeltaTextField(
                  controller: _passwordCtrl,
                  label: 'New password',
                  obscureText: true,
                  onChanged: (_) => setState(() {}),
                ),
              ],
              if (_error != null) ...[
                Text(_error!, style: AppTypography.body.copyWith(color: AppColors.danger)),
                const SizedBox(height: AppSpacing.md),
              ],
              if (_message != null) ...[
                Text(_message!, style: AppTypography.body.copyWith(color: AppColors.textSecondary)),
                const SizedBox(height: AppSpacing.md),
              ],
              const SizedBox(height: AppSpacing.sm),
              if (!_sent)
                PrimaryButton(
                  title: 'Send reset email',
                  onPressed: _requestReset,
                  loading: _submitting,
                  disabled: !_emailCtrl.text.contains('@'),
                )
              else
                PrimaryButton(
                  title: 'Set new password',
                  onPressed: _confirmReset,
                  loading: _submitting,
                  disabled: _tokenCtrl.text.trim().isEmpty || _passwordCtrl.text.length < 8,
                ),
            ],
          ),
        ),
      ),
    );
  }
}
