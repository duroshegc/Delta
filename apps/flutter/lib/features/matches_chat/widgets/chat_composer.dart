import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/utils/formatters.dart';
import '../../../shared/widgets/glass_pane.dart';
import '../../live_match/ongoing_call.dart';
import '../matches_provider.dart';
import '../voice.dart';
import 'message_bubble.dart';

final imagePickerProvider = Provider<ImagePicker>((ref) => ImagePicker());

/// Where a message is written, and photos and voice messages are added.
class ChatComposer extends ConsumerStatefulWidget {
  const ChatComposer({
    super.key,
    required this.matchId,
    required this.draft,
    required this.theirName,
    required this.onSent,
    this.replyTo,
    this.starterId,
    required this.onCancelReply,
  });

  final String matchId;
  final TextEditingController draft;
  final String theirName;
  final ChatMessage? replyTo;

  /// The suggestion that [draft] began with.
  final String? starterId;
  final VoidCallback onCancelReply;
  final VoidCallback onSent;

  @override
  ConsumerState<ChatComposer> createState() => _ChatComposerState();
}

class _ChatComposerState extends ConsumerState<ChatComposer> {
  static const _sayTypingEvery = Duration(seconds: 4);

  late final MatchesNotifier _matches = ref.read(matchesProvider.notifier);
  bool _sending = false;
  Uint8List? _photo;

  /// While a voice message is being recorded, and until it is sent.
  final _recorded = Stopwatch();
  Timer? _tick;
  bool _recording = false;

  DateTime? _saidTyping;

  @override
  void initState() {
    super.initState();
    widget.draft.addListener(_draftChanged);
  }

  @override
  void dispose() {
    widget.draft.removeListener(_draftChanged);
    _tick?.cancel();
    if (_saidTyping != null) _say(typing: false);
    super.dispose();
  }

  void _draftChanged() {
    setState(() {});
    final last = _saidTyping;
    if (widget.draft.text.trim().isEmpty) {
      if (last != null) _say(typing: false);
    } else if (last == null || DateTime.now().difference(last) > _sayTypingEvery) {
      _say(typing: true);
    }
  }

  void _say({required bool typing}) {
    _saidTyping = typing ? DateTime.now() : null;
    // Only a nicety, so nobody has to know when it fails.
    _matches.showTyping(widget.matchId, typing: typing).ignore();
  }

  void _showError(Object err, String fallback) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(getApiErrorMessage(err, fallback))),
    );
  }

  Future<void> _send() async {
    final text = widget.draft.text.trim();
    final photo = _photo;
    if ((text.isEmpty && photo == null) || _sending) return;
    HapticFeedback.lightImpact();
    final replyTo = widget.replyTo?.id;
    final starter = widget.starterId;
    setState(() => _sending = true);
    // The server takes a new message as the end of the typing.
    _saidTyping = null;
    widget.draft.clear();
    try {
      await _matches.sendMessage(widget.matchId, text,
          photo: photo, replyToId: replyTo, starterId: starter);
      if (!mounted) return;
      _photo = null;
      widget.onSent();
    } catch (err) {
      if (!mounted) return;
      // Give the text back so nobody has to type it again.
      if (widget.draft.text.isEmpty) widget.draft.text = text;
      _showError(err, 'Could not send message');
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _pickPhoto() async {
    final source = await showModalBottomSheet<ImageSource>(
      context: context,
      backgroundColor: AppColors.sheet,
      showDragHandle: true,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            for (final (source, icon, label) in const [
              (ImageSource.camera, Icons.photo_camera_outlined, 'Take a photo'),
              (ImageSource.gallery, Icons.photo_library_outlined, 'Choose a photo'),
            ])
              ListTile(
                leading: Icon(icon, color: AppColors.textPrimary),
                title: Text(label, style: AppTypography.body),
                onTap: () => Navigator.pop(context, source),
              ),
          ],
        ),
      ),
    );
    if (source == null || !mounted) return;
    if (source == ImageSource.camera && busyWithCall(context, ref)) return;
    try {
      final picked = await ref.read(imagePickerProvider).pickImage(
            source: source,
            imageQuality: 85,
            maxWidth: 2048,
            maxHeight: 2048,
          );
      final bytes = await picked?.readAsBytes();
      if (mounted && bytes != null) setState(() => _photo = bytes);
    } on PlatformException catch (err) {
      if (!mounted) return;
      _showError(
        err.code.contains('denied')
            ? Exception('Allow Delta to use your camera and photos in Settings.')
            : Exception('Could not open the photo'),
        '',
      );
    }
  }

  Future<void> _record() async {
    if (busyWithCall(context, ref)) return;
    ref.read(voicePlayerProvider.notifier).stop();
    FocusScope.of(context).unfocus();
    try {
      final allowed = await ref.read(voiceRecorderProvider).start();
      if (!mounted) return;
      if (!allowed) {
        _showError(Exception('Allow Delta to use your microphone in Settings.'), '');
        return;
      }
      HapticFeedback.lightImpact();
      _recorded
        ..reset()
        ..start();
      _tick = Timer.periodic(const Duration(milliseconds: 200), (_) {
        if (_recorded.elapsed >= maxVoiceLength && _recorded.isRunning) {
          _recorded.stop();
          ref.read(voiceRecorderProvider).stop().ignore();
        }
        setState(() {});
      });
      setState(() => _recording = true);
    } catch (_) {
      if (mounted) _showError(Exception('Could not start recording'), '');
    }
  }

  void _endRecording() {
    _tick?.cancel();
    _recorded.stop();
    setState(() => _recording = false);
  }

  Future<void> _dropRecording() async {
    _endRecording();
    await ref.read(voiceRecorderProvider).cancel();
  }

  /// Kept until it was sent, so that a bad connection does not lose it.
  Uint8List? _voice;

  Future<void> _sendVoice() async {
    if (_sending) return;
    final elapsed = _recorded.elapsed;
    if (elapsed < const Duration(seconds: 1)) return;
    HapticFeedback.lightImpact();
    _recorded.stop();
    setState(() => _sending = true);
    try {
      final bytes = _voice ??= await ref.read(voiceRecorderProvider).read();
      await _matches.sendMessage(
        widget.matchId,
        '',
        voice: (bytes: bytes, length: elapsed < maxVoiceLength ? elapsed : maxVoiceLength),
        replyToId: widget.replyTo?.id,
      );
      if (!mounted) return;
      _voice = null;
      _endRecording();
      widget.onSent();
    } catch (err) {
      if (mounted) _showError(err, 'Could not send the voice message');
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    // Kept alive while this is on screen.
    ref.watch(voiceRecorderProvider);
    final photo = _photo;
    return _surface(
      Padding(
        padding: const EdgeInsets.all(AppSpacing.sm),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (widget.replyTo case final message?)
              _attached(
                QuoteLine(
                  name: message.isMine ? 'You' : widget.theirName,
                  text: message.preview,
                  color: AppColors.textPrimary,
                ),
                'Cancel reply',
                widget.onCancelReply,
              ),
            if (photo != null)
              _attached(
                Align(
                  alignment: Alignment.centerLeft,
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(AppRadius.md),
                    child: Image.memory(
                      photo,
                      height: 96,
                      cacheHeight: 288,
                      semanticLabel: 'The photo you are sending',
                    ),
                  ),
                ),
                'Remove photo',
                _sending ? null : () => setState(() => _photo = null),
              ),
            _recording ? _recordingRow() : _writingRow(),
          ],
        ),
      ),
    );
  }

  /// A solid bar along the bottom edge, or a floating piece of clear glass.
  Widget _surface(Widget child) {
    if (AppColors.isLiquid) {
      return SafeArea(
        top: false,
        minimum: const EdgeInsets.only(bottom: AppSpacing.sm),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: AppSpacing.sm),
          child: GlassPane(borderRadius: BorderRadius.circular(32), child: child),
        ),
      );
    }
    return DecoratedBox(
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border(top: BorderSide(color: AppColors.surface3)),
      ),
      child: SafeArea(top: false, child: child),
    );
  }

  Widget _attached(Widget child, String label, VoidCallback? onRemove) => Padding(
        padding: const EdgeInsets.fromLTRB(AppSpacing.sm, 0, 0, AppSpacing.sm),
        child: Row(
          children: [
            Expanded(child: child),
            IconButton(
              tooltip: label,
              onPressed: onRemove,
              icon: Icon(Icons.close, color: AppColors.textSecondary),
            ),
          ],
        ),
      );

  Widget _roundButton(String label, IconData icon, VoidCallback? onTap) => IconButton.filled(
        tooltip: label,
        onPressed: onTap,
        style: IconButton.styleFrom(
          fixedSize: const Size.square(48),
          backgroundColor: AppColors.primary,
          foregroundColor: AppColors.white,
        ),
        icon: _sending
            ? SizedBox.square(
                dimension: 20,
                child: CircularProgressIndicator(strokeWidth: 2, color: AppColors.textMuted),
              )
            : Icon(icon),
      );

  Widget _recordingRow() => Row(
        children: [
          IconButton(
            tooltip: 'Delete recording',
            onPressed: _sending
                ? null
                : () {
                    _voice = null;
                    _dropRecording().ignore();
                  },
            icon: Icon(Icons.delete_outline_rounded, color: AppColors.danger),
          ),
          const SizedBox(width: AppSpacing.sm),
          Icon(
            _recorded.isRunning ? Icons.fiber_manual_record : Icons.stop_rounded,
            color: AppColors.danger,
            size: 16,
          ),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            child: Text(
              '${_recorded.isRunning ? 'Recording' : 'Recorded'} '
              '${formatElapsed(_recorded.elapsed.inSeconds)}',
              style: AppTypography.body,
            ),
          ),
          _roundButton('Send voice message', Icons.arrow_upward_rounded,
              _sending ? null : _sendVoice),
        ],
      );

  Widget _writingRow() {
    final empty = widget.draft.text.trim().isEmpty && _photo == null;
    return Row(
      crossAxisAlignment: CrossAxisAlignment.end,
      children: [
        IconButton(
          tooltip: 'Add a photo',
          onPressed: _sending ? null : _pickPhoto,
          constraints: const BoxConstraints.tightFor(width: 48, height: 48),
          icon: Icon(Icons.add_photo_alternate_outlined, color: AppColors.primaryAccent),
        ),
        const SizedBox(width: AppSpacing.xs),
        Expanded(
          child: TextField(
            controller: widget.draft,
            minLines: 1,
            maxLines: 5,
            textCapitalization: TextCapitalization.sentences,
            style: AppTypography.body,
            decoration: InputDecoration(
              hintText: _photo == null ? 'Write a message' : 'Add a caption',
              hintStyle: AppTypography.body.copyWith(color: AppColors.textMuted),
              filled: true,
              // The glass is the field already.
              fillColor: AppColors.isLiquid ? Colors.transparent : AppColors.surface2,
              contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(AppRadius.xl),
                borderSide: BorderSide.none,
              ),
            ),
          ),
        ),
        const SizedBox(width: AppSpacing.xs),
        if (empty && !_sending)
          _roundButton('Record a voice message', Icons.mic_none_rounded, _record)
        else
          _roundButton('Send', Icons.arrow_upward_rounded, empty || _sending ? null : _send),
      ],
    );
  }
}
