import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/config/env.dart';
import '../../../core/site_pages.dart';
import '../../../core/telemetry.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/theme/appearance.dart';
import '../../auth/auth_provider.dart';
import '../../wallet/wallet_provider.dart';
import '../settings_api.dart';

class SettingsScreen extends ConsumerStatefulWidget {
  const SettingsScreen({super.key});

  @override
  ConsumerState<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends ConsumerState<SettingsScreen> {
  bool _showDistance = true;
  bool _bestPhotoFirst = true;
  bool _callInvites = true;
  bool _matches = true;
  bool _messages = true;
  bool _calls = true;
  bool _powerHour = true;

  /// Null until known, so that nobody is asked for nothing.
  bool? _emailConfirmed;

  @override
  void initState() {
    super.initState();
    Future.microtask(() async {
      try {
        final confirmed = await ref.read(settingsApiProvider).isEmailConfirmed();
        if (mounted) setState(() => _emailConfirmed = confirmed);
      } catch (_) {}
    });
    Future.microtask(() async {
      try {
        final prefs = await ref.read(settingsApiProvider).getPreferences();
        if (!mounted) return;
        setState(() {
          _showDistance = prefs.showDistance;
          _bestPhotoFirst = prefs.bestPhotoFirst;
          _callInvites = prefs.callInvites;
          _matches = prefs.matches;
          _messages = prefs.messages;
          _calls = prefs.calls;
          _powerHour = prefs.powerHour;
        });
      } catch (_) {}
    });
  }

  Future<void> _updatePref(
    Map<String, dynamic> patch,
    VoidCallback apply,
    VoidCallback revert,
  ) async {
    setState(apply);
    try {
      await ref.read(settingsApiProvider).updatePreferences(patch);
    } catch (err) {
      if (!mounted) return;
      setState(revert);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(getApiErrorMessage(err, 'Could not update setting'))),
      );
    }
  }

  Future<void> _resendConfirmation() async {
    try {
      await ref.read(settingsApiProvider).resendConfirmation();
      if (mounted) showInfo(context, 'Check your inbox', 'Open the link we sent you to confirm your email.');
    } catch (err) {
      if (mounted) showInfo(context, 'Not sent', getApiErrorMessage(err, 'Could not send the email'));
    }
  }

  void _setNotification(String key, bool value, ValueChanged<bool> apply) {
    _updatePref(
      {'notifications': {key: value}},
      () => apply(value),
      () => apply(!value),
    );
  }

  Future<void> _promptBreak() async {
    // Only for the note about the plan, so nobody waits long for it.
    if (ref.read(walletProvider).balance == null) {
      await ref
          .read(walletProvider.notifier)
          .load()
          .timeout(const Duration(seconds: 3), onTimeout: () {});
    }
    if (!mounted) return;
    final plan = ref.read(walletProvider).balance?.plan;
    final sure = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Take a break?'),
        content: Text([
          'Nobody new will see you, and you will get no notifications. '
              'Your matches can still write to you, and your chats, likes and delts stay.',
          'This signs you out on all your phones. Sign in again with your email and password whenever you want to come back.',
          if (plan != null && plan.renews)
            'This does not cancel ${plan.name}. Cancel it in '
                '${plan.platform == 'ios' ? 'the App Store' : 'Google Play'}, or it goes on costing money.',
        ].join('\n\n')),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Take a break')),
        ],
      ),
    );
    if (sure != true) return;

    try {
      await ref.read(settingsApiProvider).takeBreak();
      await ref.read(authProvider.notifier).logout();
    } catch (err) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(getApiErrorMessage(err, 'Could not pause your account'))),
      );
    }
  }

  Future<void> _promptDeleteAccount() async {
    await ref.read(walletProvider.notifier).load();
    if (!mounted) return;
    final plan = ref.read(walletProvider).balance?.plan;
    final passwordCtrl = TextEditingController();
    final password = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Confirm deletion'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('Enter your password to permanently delete your account. To hide for a while instead, choose Take a break.'),
            if (plan != null && plan.renews) ...[
              const SizedBox(height: AppSpacing.md),
              Text(
                'This does not cancel ${plan.name}. Cancel it first in '
                '${plan.platform == 'ios' ? 'the App Store' : 'Google Play'}, or it goes on costing money.',
              ),
            ],
            const SizedBox(height: AppSpacing.md),
            TextField(
              controller: passwordCtrl,
              obscureText: true,
              decoration: const InputDecoration(
                hintText: 'Password',
                border: OutlineInputBorder(),
              ),
            ),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          TextButton(
            onPressed: () => Navigator.pop(ctx, passwordCtrl.text),
            child: Text('Delete', style: TextStyle(color: AppColors.danger)),
          ),
        ],
      ),
    );
    if (password == null || password.isEmpty) return;

    try {
      await ref.read(settingsApiProvider).deleteAccount(password);
      await ref.read(authProvider.notifier).logout();
    } catch (err) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(getApiErrorMessage(err, 'Could not delete account'))),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final appearance = ref.watch(appearanceProvider);
    final usage = ref.watch(usageChoiceProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Settings')),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(AppSpacing.xl),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            _section('Appearance', [
              _choice(
                const {
                  ThemeMode.system: 'System',
                  ThemeMode.light: 'Light',
                  ThemeMode.dark: 'Dark',
                },
                appearance.mode,
                ref.read(appearanceProvider.notifier).setMode,
              ),
              const Divider(height: 1),
              _choice(
                const {
                  AppLook.solid: 'Solid',
                  AppLook.frosted: 'Frosted',
                  AppLook.liquid: 'Liquid',
                },
                appearance.look,
                ref.read(appearanceProvider.notifier).setLook,
                hint: switch (appearance.look) {
                  AppLook.solid => 'Plain panels',
                  AppLook.frosted => 'Frosted glass over soft colour',
                  AppLook.liquid => 'Clear glass that floats and catches the light',
                },
              ),
            ]),
            if (Env.hasFirebase)
              _section('Notifications', [
                _toggle('Matches', _matches,
                    (v) => _setNotification('matches', v, (value) => _matches = value)),
                _toggle('Messages', _messages,
                    (v) => _setNotification('messages', v, (value) => _messages = value)),
                _toggle('Calls', _calls,
                    (v) => _setNotification('liveMatch', v, (value) => _calls = value)),
                _toggle('Power Hour', _powerHour,
                    (v) => _setNotification('powerHour', v, (value) => _powerHour = value),
                    hint: 'Up to three a day. Only the start makes a sound.'),
              ]),
            _section('Privacy', [
              _toggle('Show distance on profile', _showDistance, (v) {
                _updatePref(
                  {'privacy': {'showDistance': v}},
                  () => _showDistance = v,
                  () => _showDistance = !v,
                );
              }),
              _toggle('Best photo first', _bestPhotoFirst, (v) {
                _updatePref(
                  {'privacy': {'bestPhotoFirst': v}},
                  () => _bestPhotoFirst = v,
                  () => _bestPhotoFirst = !v,
                );
              }, hint: 'On your card, others first see the photo that gets you the most likes.'),
              _toggle('Invitations to calls', _callInvites, (v) {
                _updatePref(
                  {'privacy': {'callInvites': v}},
                  () => _callInvites = v,
                  () => _callInvites = !v,
                );
              }, hint: 'People you have not matched with can invite you to a video call later.'),
              _navRow('Hide me from people I know', () => context.push('/profile/known-people')),
              _navRow('Blocked users', () => context.push('/profile/blocked')),
              if (Env.hasFirebase) ...[
                _toggle(
                  'Share usage data',
                  usage.analytics ?? false,
                  ref.read(usageChoiceProvider.notifier).setAnalytics,
                  hint: 'Which screens and features you use',
                ),
                _toggle(
                  'Send crash reports',
                  usage.crashes,
                  ref.read(usageChoiceProvider.notifier).setCrashes,
                  hint: 'What went wrong, and on what kind of phone',
                ),
              ],
            ]),
            _section('Support', [
              _navRow('Community guidelines', () => context.push('/profile/guidelines')),
              _navRow('Help & support', () => showInfo(context, 'Help', Env.supportEmail)),
              _navRow('Privacy policy', () => openSitePage(context, 'Privacy policy', 'privacy')),
              _navRow('Child safety', () => openSitePage(context, 'Child safety', 'child-safety')),
              _navRow('Terms of service', () => openSitePage(context, 'Terms of service', 'terms')),
            ]),
            _section('Account', [
              if (_emailConfirmed == false) _navRow('Confirm your email', _resendConfirmation),
              _navRow(
                'Change email',
                () => showDialog<void>(context: context, builder: (_) => const _ChangeEmailDialog()),
              ),
              _plainRow('Sign out', AppColors.textPrimary, () => ref.read(authProvider.notifier).logout()),
              _plainRow('Take a break', AppColors.textPrimary, _promptBreak),
              _plainRow('Delete account', AppColors.danger, _promptDeleteAccount),
            ]),
            const SizedBox(height: AppSpacing.md),
            Center(
              child: Text('Delta v1.0.1', style: AppTypography.caption),
            ),
          ],
        ),
      ),
    );
  }

  Widget _section(String title, List<Widget> children) {
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.xl),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(bottom: AppSpacing.sm),
            child: Text(
              title,
              style: AppTypography.h3,
            ),
          ),
          Container(
            decoration: BoxDecoration(
              color: AppColors.surface,
              borderRadius: BorderRadius.circular(AppRadius.lg),
              border: AppShadows.edge,
            ),
            clipBehavior: Clip.antiAlias,
            child: Column(children: children),
          ),
        ],
      ),
    );
  }

  Widget _choice<T extends Object>(
    Map<T, String> options,
    T selected,
    ValueChanged<T> onChanged, {
    String? hint,
  }) {
    return Padding(
      padding: const EdgeInsets.all(AppSpacing.lg),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SegmentedButton<T>(
            showSelectedIcon: false,
            segments: [
              for (final MapEntry(:key, :value) in options.entries)
                ButtonSegment(value: key, label: Text(value)),
            ],
            selected: {selected},
            onSelectionChanged: (choice) => onChanged(choice.single),
            style: SegmentedButton.styleFrom(
              foregroundColor: AppColors.textPrimary,
              selectedBackgroundColor: AppColors.primaryGlow,
              selectedForegroundColor: AppColors.primaryDim,
              side: BorderSide(color: AppColors.surface3),
              textStyle: AppTypography.bodyMedium,
              minimumSize: const Size.fromHeight(48),
            ),
          ),
          if (hint != null) ...[
            const SizedBox(height: AppSpacing.sm),
            Text(hint, style: AppTypography.caption),
          ],
        ],
      ),
    );
  }

  Widget _toggle(String label, bool value, ValueChanged<bool> onChanged, {String? hint}) {
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg, vertical: 6),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(label, style: AppTypography.body),
                    if (hint != null) Text(hint, style: AppTypography.caption),
                  ],
                ),
              ),
              Switch(
                value: value,
                onChanged: onChanged,
                activeThumbColor: AppColors.white,
                activeTrackColor: AppColors.primary,
                inactiveThumbColor: AppColors.textSecondary,
                inactiveTrackColor: AppColors.surface2,
              ),
            ],
          ),
        ),
        const Divider(height: 1),
      ],
    );
  }

  Widget _navRow(String label, VoidCallback onTap) {
    return InkWell(
      onTap: onTap,
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg, vertical: 14),
            child: Row(
              children: [
                Expanded(child: Text(label, style: AppTypography.body)),
                Icon(Icons.chevron_right, color: AppColors.textMuted),
              ],
            ),
          ),
          const Divider(height: 1),
        ],
      ),
    );
  }

  Widget _plainRow(String label, Color color, VoidCallback onTap) {
    return InkWell(
      onTap: onTap,
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg, vertical: 14),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    label,
                    style: AppTypography.body.copyWith(color: color),
                  ),
                ),
              ],
            ),
          ),
          const Divider(height: 1),
        ],
      ),
    );
  }
}

class _ChangeEmailDialog extends ConsumerStatefulWidget {
  const _ChangeEmailDialog();

  @override
  ConsumerState<_ChangeEmailDialog> createState() => _ChangeEmailDialogState();
}

class _ChangeEmailDialogState extends ConsumerState<_ChangeEmailDialog> {
  final _emailCtrl = TextEditingController();
  final _passwordCtrl = TextEditingController();
  bool _sending = false;
  bool _sent = false;
  String? _error;

  @override
  void dispose() {
    _emailCtrl.dispose();
    _passwordCtrl.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      await ref
          .read(settingsApiProvider)
          .changeEmail(_emailCtrl.text.trim().toLowerCase(), _passwordCtrl.text);
      if (mounted) setState(() => _sent = true);
    } catch (err) {
      if (mounted) setState(() => _error = getApiErrorMessage(err, 'Could not change your email'));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_sent) {
      return AlertDialog(
        title: const Text('Check your inbox'),
        content: Text(
          'Open the link we sent to ${_emailCtrl.text.trim()}. '
          'Until then you sign in with your current email.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: const Text('OK')),
        ],
      );
    }
    return AlertDialog(
      title: const Text('Change email'),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              controller: _emailCtrl,
              autofocus: true,
              keyboardType: TextInputType.emailAddress,
              autofillHints: const [AutofillHints.email],
              onChanged: (_) => setState(() {}),
              decoration: const InputDecoration(
                labelText: 'New email',
                border: OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: AppSpacing.md),
            TextField(
              controller: _passwordCtrl,
              obscureText: true,
              onChanged: (_) => setState(() {}),
              decoration: InputDecoration(
                labelText: 'Your password',
                border: const OutlineInputBorder(),
                errorText: _error,
                errorMaxLines: 3,
              ),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        TextButton(
          onPressed: _sending || !_emailCtrl.text.contains('@') || _passwordCtrl.text.isEmpty
              ? null
              : _send,
          child: Text(_sending ? 'Sending…' : 'Send link'),
        ),
      ],
    );
  }
}
