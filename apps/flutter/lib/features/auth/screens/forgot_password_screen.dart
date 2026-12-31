import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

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
  bool _sent = false;
  bool _submitting = false;
  String? _error;

  @override
  void dispose() {
    _emailCtrl.dispose();
    super.dispose();
  }

  Future<void> _requestReset() async {
    setState(() {
      _error = null;
      _submitting = true;
    });
    try {
      await ref
          .read(authApiProvider)
          .requestPasswordReset(_emailCtrl.text.trim().toLowerCase());
      if (!mounted) return;
      setState(() => _sent = true);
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
                _sent
                    ? 'If there is an account with this email, a link is on its way. '
                        'Open it to choose a new password, then sign in here.'
                    : 'Enter your email and we will send you a link to choose a new one.',
                style: AppTypography.body.copyWith(color: AppColors.textSecondary),
              ),
              const SizedBox(height: AppSpacing.xl),
              DeltaTextField(
                controller: _emailCtrl,
                label: 'Email',
                placeholder: 'you@example.com',
                keyboardType: TextInputType.emailAddress,
                autofocus: true,
                textInputAction: TextInputAction.send,
                autofillHints: const [AutofillHints.email],
                onSubmitted: (value) {
                  if (value.contains('@') && !_submitting) _requestReset();
                },
                onChanged: (_) => setState(() {}),
              ),
              if (_error != null) ...[
                Text(_error!, style: AppTypography.body.copyWith(color: AppColors.danger)),
                const SizedBox(height: AppSpacing.md),
              ],
              const SizedBox(height: AppSpacing.sm),
              PrimaryButton(
                title: _sent ? 'Send it again' : 'Send reset email',
                onPressed: _requestReset,
                loading: _submitting,
                disabled: !_emailCtrl.text.contains('@'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
