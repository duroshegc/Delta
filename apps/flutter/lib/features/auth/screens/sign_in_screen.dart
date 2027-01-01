import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/delta_logo.dart';
import '../../../shared/widgets/delta_text_field.dart';
import '../../../shared/widgets/primary_button.dart';
import '../../../shared/widgets/screen_backdrop.dart';
import '../auth_provider.dart';

class SignInScreen extends ConsumerStatefulWidget {
  const SignInScreen({super.key, this.startWithSignUp = false});

  final bool startWithSignUp;

  @override
  ConsumerState<SignInScreen> createState() => _SignInScreenState();
}

class _SignInScreenState extends ConsumerState<SignInScreen> {
  final _nameCtrl = TextEditingController();
  final _emailCtrl = TextEditingController();
  final _passwordCtrl = TextEditingController();
  final _nameFocus = FocusNode();
  final _emailFocus = FocusNode();
  final _passwordFocus = FocusNode();

  late bool _isSignUp = widget.startWithSignUp;
  bool _submitting = false;
  String? _error;

  /// Suspended or banned: signing in is no use, an appeal may be.
  bool _closed = false;

  @override
  void dispose() {
    _nameCtrl.dispose();
    _emailCtrl.dispose();
    _passwordCtrl.dispose();
    _nameFocus.dispose();
    _emailFocus.dispose();
    _passwordFocus.dispose();
    super.dispose();
  }

  void _switchTo({required bool signUp}) {
    if (signUp == _isSignUp) return;
    setState(() {
      _isSignUp = signUp;
      _error = null;
    });
    // The name field only exists once this has been drawn.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) (signUp ? _nameFocus : _emailFocus).requestFocus();
    });
  }

  bool get _hasEmail => _emailCtrl.text.trim().contains('@');

  /// The keyboard's Done key: sends the form, or goes to what is missing.
  void _done() {
    if (_canSubmit) {
      _submit();
    } else {
      (_hasEmail ? _passwordFocus : _emailFocus).requestFocus();
    }
  }

  bool _isValidSignupPassword(String value) =>
      value.length >= 8 &&
      RegExp(r'[A-Z]').hasMatch(value) &&
      RegExp(r'[a-z]').hasMatch(value) &&
      RegExp(r'[0-9]').hasMatch(value) &&
      RegExp(r'[!@#$%^&*()_+\-=\[\]{};:"\\|,.<>/?]').hasMatch(value);

  bool get _canSubmit {
    final pw = _passwordCtrl.text;
    return _hasEmail && (_isSignUp ? _isValidSignupPassword(pw) : pw.isNotEmpty);
  }

  Future<void> _submit() async {
    final email = _emailCtrl.text.trim().toLowerCase();
    final password = _passwordCtrl.text;
    if (!_canSubmit || _submitting) return;

    setState(() {
      _error = null;
      _closed = false;
      _submitting = true;
    });

    try {
      final auth = ref.read(authProvider.notifier);
      if (_isSignUp) {
        await auth.signUp(
          email,
          password,
          name: _nameCtrl.text.trim().isEmpty ? null : _nameCtrl.text.trim(),
        );
      } else {
        // The one of the whole app: this screen is gone by then.
        final messenger = ScaffoldMessenger.of(context);
        if (await auth.signIn(email, password)) {
          messenger.showSnackBar(const SnackBar(content: Text('Welcome back! Your break is over.')));
        }
      }
    } catch (err) {
      if (!mounted) return;
      final message = getApiErrorMessage(err);
      setState(() {
        _error = message;
        _closed = getApiErrorCode(err) == 'ACCOUNT_CLOSED';
      });
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      extendBodyBehindAppBar: true,
      appBar: AppBar(),
      body: ScreenBackdrop(
        child: Column(
          children: [
            Expanded(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(
                  AppSpacing.xl,
                  AppSpacing.base,
                  AppSpacing.xl,
                  AppSpacing.xl,
                ),
                child: AutofillGroup(child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const DeltaLogo(size: 28),
                    const SizedBox(height: AppSpacing.xl),
                    Text(
                      _isSignUp ? 'Get started' : 'Welcome back',
                      style: AppTypography.label.copyWith(
                        color: AppColors.primaryAccent,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    const SizedBox(height: AppSpacing.sm),
                    Text(
                      _isSignUp ? 'Create your\nDelta account.' : 'Pick up where\nyou left off.',
                      style: AppTypography.display.copyWith(fontSize: 36, height: 1.12),
                    ),
                    const SizedBox(height: AppSpacing.lg),
                    Container(
                      padding: const EdgeInsets.all(4),
                      decoration: BoxDecoration(
                        color: AppColors.surface,
                        borderRadius: BorderRadius.circular(AppRadius.full),
                        border: Border.all(color: AppColors.surface3),
                      ),
                      child: Row(
                        children: [
                          _ModeTab(
                            label: 'Sign in',
                            active: !_isSignUp,
                            onTap: () => _switchTo(signUp: false),
                          ),
                          _ModeTab(
                            label: 'Create account',
                            active: _isSignUp,
                            onTap: () => _switchTo(signUp: true),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: AppSpacing.lg),
                    if (_isSignUp)
                      DeltaTextField(
                        key: const ValueKey('name'),
                        controller: _nameCtrl,
                        focusNode: _nameFocus,
                        autofocus: true,
                        textInputAction: TextInputAction.next,
                        autofillHints: const [AutofillHints.givenName],
                        onSubmitted: (_) => _emailFocus.requestFocus(),
                        label: 'Name',
                        placeholder: 'Your name',
                        iconLeft: Icons.person_outline,
                        textCapitalization: TextCapitalization.words,
                        onChanged: (_) => setState(() {}),
                      ),
                    DeltaTextField(
                      key: const ValueKey('email'),
                      controller: _emailCtrl,
                      focusNode: _emailFocus,
                      textInputAction: TextInputAction.next,
                      autofillHints: const [AutofillHints.username, AutofillHints.email],
                      onSubmitted: (_) => _passwordFocus.requestFocus(),
                      label: 'Email',
                      placeholder: 'you@example.com',
                      iconLeft: Icons.mail_outline,
                      keyboardType: TextInputType.emailAddress,
                      autofocus: !_isSignUp,
                      onChanged: (_) => setState(() {}),
                    ),
                    DeltaTextField(
                      key: const ValueKey('password'),
                      controller: _passwordCtrl,
                      focusNode: _passwordFocus,
                      textInputAction: TextInputAction.done,
                      autofillHints: [
                        _isSignUp ? AutofillHints.newPassword : AutofillHints.password,
                      ],
                      onSubmitted: (_) => _done(),
                      label: 'Password',
                      placeholder: _isSignUp ? '8+ chars, Aa, 1, symbol' : 'Your password',
                      hint: _isSignUp
                          ? '8+ characters with uppercase, lowercase, number, and symbol'
                          : null,
                      iconLeft: Icons.lock_outline,
                      obscureText: true,
                      onChanged: (_) => setState(() {}),
                    ),
                    if (_error != null) ...[
                      const SizedBox(height: AppSpacing.xs),
                      Container(
                        padding: const EdgeInsets.all(AppSpacing.md),
                        decoration: BoxDecoration(
                          color: AppColors.dangerBg,
                          borderRadius: BorderRadius.circular(AppRadius.md),
                        ),
                        child: Row(
                          children: [
                            Container(
                              width: 22,
                              height: 22,
                              decoration: BoxDecoration(
                                color: AppColors.danger,
                                shape: BoxShape.circle,
                              ),
                              alignment: Alignment.center,
                              child: const Text(
                                '!',
                                style: TextStyle(
                                  color: AppColors.white,
                                  fontWeight: FontWeight.w800,
                                ),
                              ),
                            ),
                            const SizedBox(width: AppSpacing.sm),
                            Expanded(
                              child: Text(
                                _error!,
                                style: AppTypography.body.copyWith(color: AppColors.danger),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ],
                )),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(
                AppSpacing.xl,
                0,
                AppSpacing.xl,
                AppSpacing.lg,
              ),
              child: Column(
                children: [
                  PrimaryButton(
                    title: _isSignUp ? 'Create account' : 'Sign in',
                    iconLeft: Icons.arrow_forward,
                    onPressed: _submit,
                    loading: _submitting,
                    disabled: !_canSubmit,
                  ),
                  const SizedBox(height: AppSpacing.xs),
                  if (!_isSignUp)
                  TextButton(
                    onPressed: _closed
                        ? () => showDialog<void>(
                              context: context,
                              builder: (_) => _AppealDialog(
                                email: _emailCtrl.text.trim().toLowerCase(),
                                password: _passwordCtrl.text,
                              ),
                            )
                        : () => context.push('/forgot-password'),
                    child: Text(
                      _closed ? 'Ask us to look again' : 'Forgot password',
                      style: AppTypography.label.copyWith(
                        color: AppColors.primaryAccent,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _AppealDialog extends ConsumerStatefulWidget {
  const _AppealDialog({required this.email, required this.password});

  final String email;
  final String password;

  @override
  ConsumerState<_AppealDialog> createState() => _AppealDialogState();
}

class _AppealDialogState extends ConsumerState<_AppealDialog> {
  static const _minLength = 10;

  final _messageCtrl = TextEditingController();
  bool _sending = false;
  bool _sent = false;
  String? _error;

  @override
  void dispose() {
    _messageCtrl.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      await ref
          .read(authApiProvider)
          .appeal(widget.email, widget.password, _messageCtrl.text.trim());
      if (mounted) setState(() => _sent = true);
    } catch (err) {
      if (mounted) setState(() => _error = getApiErrorMessage(err, 'Could not send it'));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_sent) {
      return AlertDialog(
        title: const Text('We got it'),
        content: Text('Someone on our team will read it and answer to ${widget.email}.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: const Text('OK')),
        ],
      );
    }
    return AlertDialog(
      title: const Text('Ask us to look again'),
      content: SizedBox(width: double.maxFinite, child: TextField(
        controller: _messageCtrl,
        autofocus: true,
        minLines: 3,
        maxLines: 6,
        maxLength: 2000,
        textCapitalization: TextCapitalization.sentences,
        onChanged: (_) => setState(() {}),
        decoration: InputDecoration(
          hintText: 'Tell us what happened',
          border: const OutlineInputBorder(),
          counterText: '',
          errorText: _error,
          errorMaxLines: 3,
        ),
      ),),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        TextButton(
          onPressed:
              _sending || _messageCtrl.text.trim().length < _minLength ? null : _send,
          child: Text(_sending ? 'Sending…' : 'Send'),
        ),
      ],
    );
  }
}

class _ModeTab extends StatelessWidget {
  const _ModeTab({
    required this.label,
    required this.active,
    required this.onTap,
  });

  final String label;
  final bool active;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Expanded(
      child: GestureDetector(
        onTap: onTap,
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 160),
          padding: const EdgeInsets.symmetric(vertical: 10),
          decoration: BoxDecoration(
            color: active ? AppColors.primaryGlow : Colors.transparent,
            borderRadius: BorderRadius.circular(AppRadius.full),
          ),
          alignment: Alignment.center,
          child: Text(
            label,
            style: AppTypography.label.copyWith(
              color: active ? AppColors.primaryDim : AppColors.textSecondary,
              fontWeight: FontWeight.w600,
            ),
          ),
        ),
      ),
    );
  }
}
