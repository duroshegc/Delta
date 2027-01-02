import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../known_people.dart';

class KnownPeopleScreen extends ConsumerStatefulWidget {
  const KnownPeopleScreen({super.key});

  @override
  ConsumerState<KnownPeopleScreen> createState() => _KnownPeopleScreenState();
}

class _KnownPeopleScreenState extends ConsumerState<KnownPeopleScreen> {
  bool _busy = false;
  bool? _allowed;
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    _checkPermission();
    // Back from the phone's settings.
    _lifecycle = AppLifecycleListener(onResume: _checkPermission);
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    super.dispose();
  }

  Future<void> _checkPermission() async {
    try {
      final allowed = await ref.read(phoneContactsProvider).allowed();
      if (!mounted) return;
      final granted = allowed && _allowed == false;
      setState(() => _allowed = allowed);
      if (granted && (ref.read(knownPeopleProvider).value?.on ?? false)) await _turnOn();
    } catch (_) {
      // Says nothing about the contacts then.
    }
  }

  KnownPeopleNotifier get _people => ref.read(knownPeopleProvider.notifier);

  Future<bool> _do(Future<void> Function() change) async {
    if (_busy) return false;
    setState(() => _busy = true);
    try {
      await change();
      return true;
    } catch (err) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(getApiErrorMessage(err, 'Could not save that. Try again.'))),
        );
      }
      return false;
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _turnOn() async {
    await _do(_people.turnOn);
    if (!mounted) return;
    final allowed = await ref.read(phoneContactsProvider).allowed().catchError((_) => false);
    if (mounted) setState(() => _allowed = allowed);
  }

  Future<void> _turnOff(KnownPeople people) async {
    final extra = [
      if (people.addedByHand > 0) 'the people you added yourself',
      if (people.hasPhone) 'your phone number',
    ].join(' and ');
    if (extra.isNotEmpty) {
      final sure = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Turn this off?'),
          content: Text('This also removes $extra.'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
            TextButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Turn off')),
          ],
        ),
      );
      if (sure != true) return;
    }
    await _do(_people.turnOff);
  }

  Future<void> _allow() async {
    final phone = ref.read(phoneContactsProvider);
    if (await phone.ask()) return _turnOn();
    await phone.openSettings();
  }

  Future<void> _add({required bool myNumber}) async {
    final hash = await showDialog<String>(
      context: context,
      builder: (_) => _ContactDialog(myNumber: myNumber, country: ref.read(phoneContactsProvider).country),
    );
    if (hash == null) return;
    final saved = await _do(() => myNumber ? _people.setPhone(hash) : _people.addByHand(hash));
    if (!saved || !mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(myNumber ? 'Your number is saved' : "You won't see each other on Delta")),
    );
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(knownPeopleProvider);
    final people = state.value;
    return Scaffold(
      appBar: AppBar(title: const Text('People you know')),
      body: people == null
          ? Center(
              child: state.hasError
                  ? TextButton(
                      onPressed: () => ref.invalidate(knownPeopleProvider),
                      child: const Text('Could not load this. Try again'),
                    )
                  : const CircularProgressIndicator(),
            )
          : ListView(
              padding: const EdgeInsets.all(AppSpacing.xl),
              children: [
                _card([
                  SwitchListTile(
                    title: Text('Hide me from people I know', style: AppTypography.bodyMedium),
                    subtitle: const Text(
                      "You and the people in your contacts won't see each other on Delta. Nobody is told.",
                    ),
                    value: people.on,
                    activeThumbColor: AppColors.white,
                    activeTrackColor: AppColors.primary,
                    onChanged: _busy ? null : (on) => on ? _turnOn() : _turnOff(people),
                  ),
                ]),
                const SizedBox(height: AppSpacing.sm),
                Text(
                  'Names never leave your phone. Phone numbers and emails are scrambled first, used only for this, '
                  'and deleted when you turn it off. People you already matched with stay in your chats.',
                  style: AppTypography.caption,
                ),
                if (people.on) ...[
                  const SizedBox(height: AppSpacing.xl),
                  _card([
                    if (_allowed == false)
                      ListTile(
                        leading: const Icon(Icons.contacts_outlined),
                        title: const Text("Delta can't see your contacts"),
                        subtitle: const Text('Allow it, or add people yourself below.'),
                        trailing: TextButton(onPressed: _busy ? null : _allow, child: const Text('Allow')),
                      )
                    else
                      ListTile(
                        leading: const Icon(Icons.contacts_outlined),
                        title: Text(switch (people.contacts) {
                          0 => 'No numbers or emails in your contacts',
                          1 => '1 number or email from your contacts',
                          final count => '$count numbers and emails from your contacts',
                        }),
                        subtitle: const Text('Kept up to date when you open Delta.'),
                      ),
                    const Divider(height: 1),
                    ListTile(
                      leading: const Icon(Icons.person_add_alt_outlined),
                      title: const Text('Add someone yourself'),
                      subtitle: Text(people.addedByHand == 0
                          ? 'For someone who is not in your contacts.'
                          : '${people.addedByHand} added'),
                      trailing: people.addedByHand == 0
                          ? null
                          : TextButton(
                              onPressed: _busy ? null : () => _do(_people.clearByHand),
                              child: const Text('Remove all'),
                            ),
                      onTap: _busy ? null : () => _add(myNumber: false),
                    ),
                    const Divider(height: 1),
                    ListTile(
                      leading: const Icon(Icons.phone_outlined),
                      title: Text(people.hasPhone ? 'Your number is saved' : 'Add your own number'),
                      subtitle: const Text(
                        "If someone else who hides has your number saved, you won't see each other either. "
                        'Nobody can see it.',
                      ),
                      trailing: people.hasPhone
                          ? TextButton(
                              onPressed: _busy ? null : () => _do(() => _people.setPhone(null)),
                              child: const Text('Remove'),
                            )
                          : null,
                      onTap: _busy ? null : () => _add(myNumber: true),
                    ),
                  ]),
                ],
              ],
            ),
    );
  }

  Widget _card(List<Widget> children) => Material(
        color: AppColors.surface,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(AppRadius.lg),
          side: BorderSide(color: AppColors.surface3),
        ),
        clipBehavior: Clip.antiAlias,
        child: Column(children: children),
      );
}

/// Returns the scrambled number or address.
class _ContactDialog extends StatefulWidget {
  const _ContactDialog({required this.myNumber, this.country});

  final bool myNumber;
  final String? country;

  @override
  State<_ContactDialog> createState() => _ContactDialogState();
}

class _ContactDialogState extends State<_ContactDialog> {
  final _text = TextEditingController();
  String? _error;

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  void _save() {
    final text = _text.text;
    final hash = !widget.myNumber && text.contains('@')
        ? emailHash(text)
        : phoneHash(text, country: widget.country);
    if (hash != null) return Navigator.pop(context, hash);
    setState(() => _error = text.contains('@')
        ? 'Check the email address'
        : 'Check the number. Start with + and the country code, like +1 512 555 0123.');
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(widget.myNumber ? 'Your phone number' : 'Add someone you know'),
      content: TextField(
        controller: _text,
        autofocus: true,
        keyboardType: widget.myNumber ? TextInputType.phone : TextInputType.emailAddress,
        autofillHints: widget.myNumber ? const [AutofillHints.telephoneNumber] : null,
        onSubmitted: (_) => _save(),
        decoration: InputDecoration(
          labelText: widget.myNumber ? 'Phone number' : 'Their phone number or email',
          border: const OutlineInputBorder(),
          errorText: _error,
          errorMaxLines: 3,
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        TextButton(onPressed: _save, child: const Text('Save')),
      ],
    );
  }
}
